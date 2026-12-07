// Bundle a TSX component for node:test without a bundler dependency of its own:
// esbuild strips the JSX and TypeScript, CSS imports become no-ops, and React
// stays external so the test and the component share one React instance.
import {createRequire} from 'node:module'
import {build} from 'esbuild'

const require = createRequire(import.meta.url)

export async function loadComponent(entry, mocks = {}) {
  const {
    outputFiles: [output]
  } = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react/jsx-runtime', ...Object.keys(mocks)],
    plugins: [
      {
        name: 'component-tests',
        setup(builder) {
          builder.onLoad({filter: /\.css$/}, () => ({contents: '', loader: 'js'}))
        }
      }
    ]
  })
  const module = {exports: {}}
  new Function('module', 'exports', 'require', output.text)(module, module.exports, path => (Object.hasOwn(mocks, path) ? mocks[path] : require(path)))
  return module.exports
}
