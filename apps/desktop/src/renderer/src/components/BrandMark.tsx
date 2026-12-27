const RING = 'M80 49.98C80.01 62.12 72.7 73.06 61.49 77.71C50.28 82.36 37.37 79.8 28.79 71.21C20.2 62.63 17.64 49.72 22.29 38.51C26.94 27.3 37.88 19.99 50.02 20C52.51 20 54.52 22.02 54.52 24.5C54.52 26.99 52.5 29 50.02 29C41.52 28.99 33.86 34.11 30.6 41.96C27.35 49.81 29.14 58.84 35.15 64.85C41.16 70.86 50.19 72.65 58.04 69.4C65.89 66.14 71.01 58.48 71 49.98C71 47.5 73.01 45.48 75.5 45.48C77.98 45.48 80 47.49 80 49.98Z'

export const BrandMark = ({ size, active = false }: { size: number; active?: boolean | undefined }) => <span className="brand-mark" style={{ width: size, height: size }} aria-hidden>
  <svg className={active ? 'spin' : undefined} viewBox="10 10 80 80"><path d={RING} /><circle cx="68.03" cy="31.97" r="8" /></svg>
</span>
