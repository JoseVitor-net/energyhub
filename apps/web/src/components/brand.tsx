/**
 * ENERGYHUB brand mark — the same lightning tile used by the Windows agent
 * and the favicon. Rendered from /logo.svg so every surface stays in sync.
 */
export function BrandMark({
  size = 40,
  glow = false,
  className,
}: {
  size?: number;
  glow?: boolean;
  className?: string;
}) {
  const classes = ['eh-brand-mark', glow ? 'eh-brand-mark--glow' : '', className ?? '']
    .filter(Boolean)
    .join(' ');
  return (
    <img
      src="/logo.svg"
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      className={classes}
      draggable={false}
    />
  );
}
