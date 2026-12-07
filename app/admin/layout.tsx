// Gives every /admin page a main landmark, so screen-reader users can jump
// straight to the content (axe: landmark-one-main and region on all 47 admin
// pages, 2026-12-07 scan). No styling: print / packing-slip pages are unchanged.
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <main>{children}</main>
}
