// Vendored upstream builds (script/openlms/build-extensions) are committed as-is.
const vendored = file =>
  /\/public\/openlms\/extensions\/(bettercanvas|tasks-for-canvas)\//.test(file)

module.exports = {
  '*.{js,jsx,ts,tsx}': files => {
    const own = files.filter(file => !vendored(file))
    if (!own.length) return []
    const args = own.map(file => JSON.stringify(file)).join(' ')
    return [`oxlint --fix ${args}`, `biome format --fix ${args}`, `git add ${args}`]
  },
  'Jenkinsfile*': () => [], // Skip linting Groovy pipeline files
}
