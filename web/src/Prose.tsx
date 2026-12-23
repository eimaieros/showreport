/** Text for a screen, where a line can break anywhere: not inside Art-Net, and not between 48 and s. */
export function Prose({ children }: { children: string }) {
  return children
    .replace(/(\d) (s|min|h|MB)\b/g, '$1\u00a0$2')
    .split(/(Art-Net)/)
    .map((part, i) => (part === 'Art-Net' ? <span key={i} className="whole">{part}</span> : part));
}
