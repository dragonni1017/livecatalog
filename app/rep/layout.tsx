// Gives every /rep page a main landmark, so screen-reader users can jump
// straight to the content (axe: landmark-one-main, region).
export default function RepLayout({ children }: { children: React.ReactNode }) {
  return <main>{children}</main>
}
