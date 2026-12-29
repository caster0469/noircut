interface IconProps {
  size?: number;
  className?: string;
}

const baseProps = (size: number, className?: string) => ({
  width: size,
  height: size,
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.4,
  strokeLinecap: 'square' as const,
  strokeLinejoin: 'miter' as const,
  className,
  'aria-hidden': true as const,
});

export function LogoMark({ size = 16, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path d="M2 2H14V4L4 14H2V2Z" fill="currentColor" />
      <path d="M14 6.5V14H6.5L14 6.5Z" fill="currentColor" opacity="0.6" />
    </svg>
  );
}

export function UploadIcon({ size = 16, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M8 10V3" />
      <path d="M5 6L8 3L11 6" />
      <path d="M3 12.5H13" />
    </svg>
  );
}

export function PlusIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M8 3V13" />
      <path d="M3 8H13" />
    </svg>
  );
}

export function MinusIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M3 8H13" />
    </svg>
  );
}

export function SkipBackIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M4 3.5V12.5" />
      <path d="M12 3.5L6.5 8L12 12.5V3.5Z" />
    </svg>
  );
}

export function PlayIcon({ size = 14, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="currentColor"
      className={className}
      aria-hidden="true"
    >
      <path d="M4.5 3L13 8L4.5 13V3Z" />
    </svg>
  );
}

export function SkipForwardIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M12 3.5V12.5" />
      <path d="M4 3.5L9.5 8L4 12.5V3.5Z" />
    </svg>
  );
}

export function VolumeIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M2.5 6H5.5L8.5 3.5V12.5L5.5 10H2.5V6Z" />
      <path d="M11 5.8C11.8 6.5 11.8 9.5 11 10.2" />
    </svg>
  );
}

export function EyeIcon({ size = 12, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M1.8 8C3.3 5.2 5.5 3.8 8 3.8C10.5 3.8 12.7 5.2 14.2 8C12.7 10.8 10.5 12.2 8 12.2C5.5 12.2 3.3 10.8 1.8 8Z" />
      <circle cx="8" cy="8" r="1.6" />
    </svg>
  );
}

export function LockIcon({ size = 12, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <rect x="3.5" y="7" width="9" height="6" />
      <path d="M5.5 7V5.2C5.5 3.8 6.6 2.8 8 2.8C9.4 2.8 10.5 3.8 10.5 5.2V7" />
    </svg>
  );
}

export function CursorIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M4 2.5L12 8.2L8.4 8.9L6.8 12.8L4 2.5Z" />
    </svg>
  );
}

export function SplitIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M8 2V14" />
      <path d="M2.5 5.5H5.5V10.5H2.5" />
      <path d="M13.5 5.5H10.5V10.5H13.5" />
    </svg>
  );
}

export function MagnetIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M4 3V8.2C4 10.4 5.8 12.2 8 12.2C10.2 12.2 12 10.4 12 8.2V3" />
      <path d="M4 5.5H6.5" />
      <path d="M9.5 5.5H12" />
    </svg>
  );
}

export function ExportIcon({ size = 13, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M8 2.5V9.5" />
      <path d="M5.2 5.3L8 2.5L10.8 5.3" />
      <path d="M3 12.5H13" />
    </svg>
  );
}

export function FilmIcon({ size = 18, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <rect x="2" y="3" width="12" height="10" />
      <path d="M5.2 3V13" />
      <path d="M10.8 3V13" />
      <path d="M2 6.3H5.2M10.8 6.3H14" />
      <path d="M2 9.7H5.2M10.8 9.7H14" />
    </svg>
  );
}
