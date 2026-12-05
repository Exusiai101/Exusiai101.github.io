/**
 * Draws ```mermaid fences in a post. Shiki has already turned each one into a
 * highlighted <pre>, which stays on screen if scripting is off, the library
 * fails to load, or the diagram does not parse. The library is only downloaded
 * on pages that have a fence.
 */
const blocks = [
  ...document.querySelectorAll<HTMLPreElement>(
    '.prose pre[data-language="mermaid"]',
  ),
].map((pre) => ({
  pre,
  source: pre.textContent ?? "",
  figure: document.createElement("figure"),
}));

const scheme = window.matchMedia("(prefers-color-scheme: dark)");

/** Mermaid cannot resolve CSS variables, so the palette is passed as strings. */
function themeVariables() {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string) => style.getPropertyValue(name).trim();
  return {
    darkMode: scheme.matches,
    fontFamily: getComputedStyle(document.body).fontFamily,
    fontSize: "15px",
    background: read("--canvas"),
    primaryColor: read("--surface"),
    primaryTextColor: read("--ink"),
    primaryBorderColor: read("--muted"),
    secondaryColor: read("--surface-tint"),
    tertiaryColor: read("--surface-tint"),
    lineColor: read("--muted"),
    textColor: read("--ink-soft"),
    edgeLabelBackground: read("--canvas"),
    noteBkgColor: read("--surface-tint"),
    noteTextColor: read("--ink"),
    noteBorderColor: read("--muted"),
  };
}

let renderCount = 0;

async function draw() {
  const { default: mermaid } = await import("mermaid");
  // Node boxes are sized from measured text, so the web font has to be in.
  await document.fonts.ready;

  mermaid.initialize({
    startOnLoad: false,
    theme: "base",
    // The default look in this version adds drop shadows, which glow on dark.
    look: "classic",
    themeVariables: themeVariables(),
    // Without this a bad diagram leaves an error graphic at the end of <body>.
    suppressErrorRendering: true,
  });

  for (const { pre, source, figure } of blocks) {
    try {
      // A fresh id each time: the old SVG is still in the document.
      const { svg, bindFunctions } = await mermaid.render(
        `mermaid-${++renderCount}`,
        source,
      );
      figure.className = "mermaid-diagram";
      figure.innerHTML = svg;
      if (pre.isConnected) pre.replaceWith(figure);
      bindFunctions?.(figure);
    } catch (error) {
      console.error("Mermaid diagram failed to render", error);
    }
  }
}

if (blocks.length > 0) {
  // Chained, so a theme flip mid-render cannot interleave two passes.
  let queue = draw().catch(console.error);
  scheme.addEventListener("change", () => {
    queue = queue.then(draw).catch(console.error);
  });
}
