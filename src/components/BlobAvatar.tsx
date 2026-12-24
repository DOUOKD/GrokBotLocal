import React from 'react';

export const BLOB_COLORS = [
  '#00b3a4',
  '#2f6bff',
  '#8b5cf6',
  '#ff3b5c',
  '#ff7a00',
  '#111111',
  '#f5c400',
  '#e879f9'
];

const SHAPES = [
  {
    circles: [
      [32, 38, 21],
      [64, 28, 21],
      [79, 55, 18],
      [47, 68, 24]
    ],
    eye: -18
  },
  {
    circles: [
      [28, 34, 20],
      [60, 30, 24],
      [76, 60, 19],
      [42, 64, 23]
    ],
    eye: 14
  },
  {
    circles: [
      [30, 44, 20],
      [54, 26, 19],
      [76, 40, 22],
      [55, 66, 28]
    ],
    eye: -8
  },
  {
    circles: [
      [26, 30, 20],
      [52, 44, 24],
      [72, 28, 18],
      [74, 62, 21],
      [38, 66, 20]
    ],
    eye: 20
  }
];

export function BlobAvatar({
  color = '#00b3a4',
  variant = 0,
  size = 40,
  className
}: {
  color?: string;
  variant?: number;
  size?: number;
  className?: string;
}) {
  const shape = SHAPES[Math.abs(variant) % SHAPES.length];
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      aria-hidden="true"
      style={{ display: 'block', flex: '0 0 auto' }}
    >
      <g fill={color}>
        {shape.circles.map(([cx, cy, r], i) => (
          <circle key={i} cx={cx} cy={cy} r={r} />
        ))}
      </g>
      <g fill="#fff" transform={`rotate(${shape.eye} 50 46)`}>
        <rect x="37" y="31" width="12" height="24" rx="6" />
        <rect x="53" y="31" width="12" height="24" rx="6" />
      </g>
    </svg>
  );
}
