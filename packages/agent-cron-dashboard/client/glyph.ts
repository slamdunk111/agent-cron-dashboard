/**
 * The sidebar glyph of the workbench page (P7b): a 16/18px inline SVG button
 * that selects the main panel via `layout.selectPanel('workbench')`.
 *
 * The component signature is the one `dsh-client-ui-sidebar` passes
 * (`{ size, active }`); the label is resolved through the client locale at
 * `apply` time and handed over as a plain string (the sidebar renders strings).
 */
export interface GlyphProps {
  size?: number
  active?: boolean
}

/** Minimal React surface the glyph factory needs. */
export interface GlyphReact {
  createElement(tag: string, props?: Record<string, unknown> | null, ...children: unknown[]): unknown
}

/**
 * Build the glyph component.
 * @param React - the module-table React (only `createElement` is used).
 * @param selectPanel - `layout.selectPanel('workbench')`.
 * @param label - already-localized panel title.
 */
export function createGlyph(React: GlyphReact, selectPanel: () => void, label: string): (props: GlyphProps) => unknown {
  const h = React.createElement
  return function WorkbenchGlyph(props: GlyphProps): unknown {
    const size = props.size ?? 18
    const colour = props.active === true ? 'var(--dsw-alias-state-business-primary, #247bbf)' : 'var(--dsw-alias-label-primary, #1b1f27)'
    return h('button', { type: 'button', 'aria-label': label, title: label, onClick: selectPanel, style: { background: 'transparent', border: 'none', padding: 0, cursor: 'pointer', color: colour, display: 'inline-flex' } },
      h('svg', { viewBox: '0 0 24 24', width: size, height: size, role: 'img', 'aria-hidden': true },
        h('rect', { x: 3, y: 4, width: 18, height: 16, rx: 3, fill: 'none', stroke: colour, strokeWidth: 1.5 }),
        h('path', { d: 'M7 9h10M7 12h10M7 15h6', stroke: colour, strokeWidth: 1.5 })))
  }
}
