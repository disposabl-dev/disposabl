import icon from '../../../apps/app/public/app-icon.png'

export function AppLogo({ size = 34 }: { size?: number }) {
  return (
    <img
      className="app-logo"
      src={icon}
      width={size}
      height={size}
      style={{ width: size, height: size, flexShrink: 0, objectFit: 'contain' }}
      alt=""
    />
  )
}
