# -*- coding: utf-8 -*-
"""Long-lived offline faster-whisper worker for GrokBot Local.

Communicates via UTF-8 JSON lines over stdin/stdout so the model stays warm
in memory across dictations. Any non-protocol logs go strictly to stderr.
"""

import json
import os
import re
import sys
import time
import traceback

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

# Ensure UTF-8 pipes on Windows regardless of console code page
try:
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

_state = {
    "model_obj": None,
    "model_name": "",
    "device": "",
    "compute_type": "",
    "download_root": "",
}

_HALLUCINATION_RE = re.compile(
    r"^(?:"
    r"谢谢观看|感谢观看|请不吝点赞|订阅|点赞|转发|打赏|明镜与点点栏目|"
    r"字幕由.{0,12}(?:提供|制作)|字幕志愿者.{0,12}|"
    r"Thanks for watching\.?|Thank you for watching\.?|Subtitles by .+"
    r")[。！？!.,，\s]*$",
    re.IGNORECASE,
)


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def log(msg):
    sys.stderr.write(f"[voice-worker] {msg}\n")
    sys.stderr.flush()


def _register_nvidia_dll_dirs():
    if sys.platform != "win32":
        return
    try:
        import site
        roots = list(site.getsitepackages() or [])
        user_site = site.getusersitepackages()
        if user_site:
            roots.append(user_site)
        added = []
        for root in roots:
            nv = os.path.join(root, "nvidia")
            if not os.path.isdir(nv):
                continue
            for sub in os.listdir(nv):
                bin_dir = os.path.join(nv, sub, "bin")
                if os.path.isdir(bin_dir):
                    try:
                        os.add_dll_directory(bin_dir)
                    except Exception:
                        pass
                    added.append(bin_dir)
        if added:
            os.environ["PATH"] = os.pathsep.join(added) + os.pathsep + os.environ.get("PATH", "")
    except Exception:
        pass


_register_nvidia_dll_dirs()


def cuda_available():
    try:
        import ctranslate2
        if int(ctranslate2.get_cuda_device_count() or 0) <= 0:
            return False
        if sys.platform == "win32":
            import ctypes
            try:
                ctypes.WinDLL("cublas64_12.dll")
            except OSError:
                return False
        return True
    except Exception:
        return False


def unload_model():
    _state["model_obj"] = None
    _state["model_name"] = ""
    _state["device"] = ""
    _state["compute_type"] = ""


def load_model(model_name, requested_device="auto", download_root="", force_cpu=False):
    from faster_whisper import WhisperModel

    model_name = (model_name or "small").strip()
    requested_device = (requested_device or "auto").strip().lower()
    if force_cpu:
        requested_device = "cpu"

    # Already warm with compatible config
    if (
        _state["model_obj"] is not None
        and _state["model_name"] == model_name
        and _state["download_root"] == (download_root or "")
        and (
            requested_device == "auto"
            or _state["device"] == requested_device
        )
    ):
        return _state["device"], _state["compute_type"]

    unload_model()

    attempts = []
    if requested_device == "cuda":
        attempts = [("cuda", "float16"), ("cuda", "int8_float16"), ("cpu", "int8")]
    elif requested_device == "cpu":
        attempts = [("cpu", "int8")]
    else:
        if cuda_available():
            attempts = [("cuda", "float16"), ("cuda", "int8_float16"), ("cpu", "int8")]
        else:
            attempts = [("cpu", "int8")]

    last_err = None
    for idx, (dev, ctype) in enumerate(attempts):
        try:
            emit({"event": "status", "phase": "loading", "model": model_name, "device": dev, "compute_type": ctype})
            kwargs = {
                "device": dev,
                "compute_type": ctype,
            }
            if download_root:
                os.makedirs(download_root, exist_ok=True)
                kwargs["download_root"] = download_root
            if dev == "cpu":
                kwargs["cpu_threads"] = max(2, min(8, (os.cpu_count() or 4)))
            model_obj = WhisperModel(model_name, **kwargs)
            _state["model_obj"] = model_obj
            _state["model_name"] = model_name
            _state["device"] = dev
            _state["compute_type"] = ctype
            _state["download_root"] = download_root or ""
            return dev, ctype
        except Exception as exc:
            last_err = exc
            log(f"load failed on {dev}/{ctype}: {exc}")
            if idx + 1 < len(attempts):
                emit({
                    "event": "fallback",
                    "fromDevice": dev,
                    "toDevice": attempts[idx + 1][0],
                    "reason": str(exc)[:220],
                })
    raise RuntimeError(f"无法加载语音模型 {model_name}: {last_err}")


def clean_text(raw):
    text = (raw or "").strip()
    if not text:
        return ""
    if _HALLUCINATION_RE.match(text):
        return ""
    return text


def load_wav_float32(wav_path):
    """Decode standard PCM WAV directly via stdlib wave + numpy (avoids PyAV v19 metadata_errors break)."""
    import wave
    import numpy as np

    with wave.open(wav_path, "rb") as wf:
        channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        framerate = wf.getframerate()
        raw = wf.readframes(wf.getnframes())
    if sampwidth != 2:
        raise ValueError(f"Unsupported WAV sample width: {sampwidth * 8}-bit")
    pcm = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if channels > 1:
        pcm = pcm.reshape(-1, channels).mean(axis=1)
    if framerate != 16000 and len(pcm) > 0:
        target_len = max(1, int(round(len(pcm) * 16000.0 / framerate)))
        x_old = np.linspace(0.0, 1.0, len(pcm), endpoint=False)
        x_new = np.linspace(0.0, 1.0, target_len, endpoint=False)
        pcm = np.interp(x_new, x_old, pcm).astype(np.float32)
    return pcm


def is_cuda_runtime_error(exc):
    msg = str(exc or "").lower()
    return any(
        k in msg
        for k in ("cuda", "cublas", "cudnn", "gpu", "out of memory", "device", "driver", "kernel")
    )


def run_transcribe(req):
    wav_path = req.get("wav_path") or ""
    if not wav_path or not os.path.exists(wav_path):
        raise FileNotFoundError(f"音频文件不存在: {wav_path}")

    model_name = req.get("model") or "small"
    requested_device = req.get("device") or "auto"
    language = (req.get("language") or "zh").strip().lower()
    if language in ("", "auto"):
        language = None
    initial_prompt = (req.get("initial_prompt") or "").strip() or None
    download_root = req.get("download_root") or ""

    t0 = time.time()
    audio_input = wav_path
    try:
        audio_input = load_wav_float32(wav_path)
    except Exception as exc:
        log(f"direct WAV decode skipped, falling back to path: {exc}")

    dev, ctype = load_model(model_name, requested_device, download_root)

    def do_once():
        model_obj = _state["model_obj"]
        raw_beam = req.get("beam_size")
        beam = int(raw_beam) if raw_beam is not None else (5 if dev == "cuda" else 1)
        beam = max(1, min(5, beam))
        segments, info = model_obj.transcribe(
            audio_input,
            language=language,
            initial_prompt=initial_prompt,
            vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 350, "speech_pad_ms": 160},
            beam_size=beam,
            best_of=1 if beam == 1 else beam,
            without_timestamps=True,
            condition_on_previous_text=False,
            no_speech_threshold=0.6,
        )
        parts = []
        for seg in segments:
            s = (seg.text or "").strip()
            if s:
                parts.append(s)
        return "".join(parts) if language == "zh" else " ".join(parts), info

    try:
        raw_text, info = do_once()
    except Exception as exc:
        if dev == "cuda" and is_cuda_runtime_error(exc):
            log(f"CUDA transcribe error, falling back to CPU int8: {exc}")
            emit({
                "event": "fallback",
                "fromDevice": "cuda",
                "toDevice": "cpu",
                "reason": str(exc)[:220],
            })
            dev, ctype = load_model(model_name, "cpu", download_root, force_cpu=True)
            raw_text, info = do_once()
        else:
            raise

    elapsed_ms = int((time.time() - t0) * 1000)
    text = clean_text(raw_text)
    return {
        "ok": True,
        "text": text,
        "language": getattr(info, "language", "") or "",
        "duration_sec": round(float(getattr(info, "duration", 0.0) or 0.0), 2),
        "elapsed_ms": elapsed_ms,
        "device": dev,
        "compute_type": ctype,
        "model": _state["model_name"],
    }


def main():
    emit({"event": "ready", "pid": os.getpid(), "cuda": cuda_available()})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            cmd = req.get("cmd")
            if cmd == "ping":
                emit({
                    "id": req_id,
                    "ok": True,
                    "model": _state["model_name"],
                    "device": _state["device"],
                    "compute_type": _state["compute_type"],
                    "cuda": cuda_available(),
                })
            elif cmd == "load":
                dev, ctype = load_model(
                    req.get("model") or "small",
                    req.get("device") or "auto",
                    req.get("download_root") or "",
                )
                emit({
                    "id": req_id,
                    "ok": True,
                    "model": _state["model_name"],
                    "device": dev,
                    "compute_type": ctype,
                })
            elif cmd == "transcribe":
                res = run_transcribe(req)
                res["id"] = req_id
                emit(res)
            elif cmd == "unload":
                unload_model()
                emit({"id": req_id, "ok": True})
            elif cmd == "quit":
                unload_model()
                emit({"id": req_id, "ok": True})
                break
            else:
                emit({"id": req_id, "ok": False, "error": f"未知命令: {cmd}"})
        except Exception as exc:
            log(traceback.format_exc())
            emit({"id": req_id, "ok": False, "error": str(exc)})


if __name__ == "__main__":
    main()
