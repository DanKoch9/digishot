import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';
import tailwindConfig from '../tailwind.config.js';

const generatedBlock = /<!-- critical-css:start -->[\s\S]*?<!-- critical-css:end -->/;
const criticalRegions = /<!-- critical-region:start -->([\s\S]*?)<!-- critical-region:end -->/g;

// Compact syntax without changing selectors, values, or their cascade order.
const compact = {
  postcssPlugin: 'compact-critical-css',
  OnceExit(root) {
    root.walkComments(comment => {
      if (!comment.text.startsWith('!')) comment.remove();
    });
    root.walk(node => {
      node.raws.before = '';
      node.raws.between = node.type === 'decl' ? ':' : '';
      if (node.nodes) {
        node.raws.after = '';
        node.raws.semicolon = false;
      }
    });
    root.raws.after = '';
  },
};

export async function generateCriticalCss({ html, styles, fonts }) {
  const regions = [...html.matchAll(criticalRegions)].map(match => match[1]);
  if (!regions.length) throw new Error('No critical regions found in public/index.html');
  const shell = html.match(/<(?:html|body)\b[^>]*>/g) || [];
  const markup = [...shell, ...regions].join('\n');
  const result = await postcss([
    tailwindcss({
      ...tailwindConfig,
      content: [{ raw: markup, extension: 'html' }],
      // Off-screen decorations must not widen the mobile viewport before full CSS.
      safelist: [...(tailwindConfig.safelist || []), 'overflow-hidden'],
    }),
    autoprefixer(),
    compact,
  ]).process(`${fonts}\n${styles.replace(/@import ['"]\.\/fonts\.css['"];\s*/, '')}`, { from: undefined, map: false });
  if (/<\/style/i.test(result.css)) throw new Error('Critical CSS contains an HTML closing style tag');
  return result.css;
}

export function criticalCssPlugin() {
  let projectRoot;
  return {
    name: 'digishot-critical-css',
    apply: 'build',
    configResolved(config) { projectRoot = config.root; },
    async writeBundle() {
      const [styles, fonts] = await Promise.all([
        readFile(resolve(projectRoot, 'src/styles.css'), 'utf8'),
        readFile(resolve(projectRoot, 'src/fonts.css'), 'utf8'),
      ]);
      for (const page of ['index.html', 'privacy.html', 'terms.html']) {
        const htmlPath = resolve(projectRoot, 'public', page);
        const html = await readFile(htmlPath, 'utf8');
        if (!generatedBlock.test(html)) throw new Error(`Missing critical CSS placeholder in public/${page}`);
        const css = await generateCriticalCss({ html, styles, fonts });
        const block = `<!-- critical-css:start -->\n  <style id="critical-styles">${css}</style>\n  <!-- critical-css:end -->`;
        const updated = html.replace(generatedBlock, () => block);
        if (updated !== html) await writeFile(htmlPath, updated);
        this.info(`${page} inline critical CSS: ${(gzipSync(css).length / 1024).toFixed(1)} KiB gzip; generated from source`);
      }
    },
  };
}
