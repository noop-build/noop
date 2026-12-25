const path = require('node:path')
const { getDefaultConfig } = require('expo/metro-config')

const projectRoot = __dirname
const sharedRoot = path.resolve(projectRoot, 'vendor', 'orca', 'shared')
// Bot avatars draw the desktop's logo drivers and geometry (pure string builders) from noop-ui.
const botAvatarsRoot = path.resolve(
  projectRoot,
  '..',
  '..',
  'packages',
  'noop-ui',
  'src',
  'lib',
  'bot-avatars'
)
// Shared hex, HSV and contrast math; bot-avatars/colors.ts and the accent derivation import it.
const colorRoot = path.resolve(projectRoot, '..', '..', 'packages', 'noop-ui', 'src', 'lib', 'color')

// Noop UI for mobile is consumed from source; see the resolver below.
const noopUiMobileRoot = path.resolve(projectRoot, '..', '..', 'packages', 'noop-ui', 'mobile')
const noopUiMobileSource = path.join(noopUiMobileRoot, 'src')
const NOOP_UI_MOBILE_PREFIX = '@noop-ui/mobile/'

const config = getDefaultConfig(projectRoot)

// Watch repo root: mobile source-control uses desktop’s pure prompt builders, outside Metro’s default mobile-only scope.
config.watchFolders = Array.from(
  new Set([...(config.watchFolders ?? []), sharedRoot, botAvatarsRoot, colorRoot, noopUiMobileRoot])
)

// RN 0.88 registers assets through the bare `react-native/asset-registry` import, which Metro resolves from
// the asset's own folder. Shared assets live outside mobile/src, so fall back to mobile's react-native.
config.resolver.extraNodeModules = {
  ...config.resolver.extraNodeModules,
  'react-native': path.join(projectRoot, 'node_modules', 'react-native')
}

// `@noop-ui/mobile/<path>` names a library source file. The library's own bare imports resolve from
// mobile, so it shares mobile's single React and React Native instead of packages/noop-ui's React.
const defaultResolveRequest = config.resolver.resolveRequest
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const resolve = defaultResolveRequest ?? context.resolveRequest
  if (moduleName.startsWith(NOOP_UI_MOBILE_PREFIX)) {
    const target = path.join(noopUiMobileSource, moduleName.slice(NOOP_UI_MOBILE_PREFIX.length))
    return resolve(context, target, platform)
  }
  const bare = !moduleName.startsWith('.') && !path.isAbsolute(moduleName)
  if (bare && context.originModulePath.startsWith(noopUiMobileRoot + path.sep)) {
    const fromMobile = { ...context, originModulePath: path.join(projectRoot, 'index.js') }
    return resolve(fromMobile, moduleName, platform)
  }
  return resolve(context, moduleName, platform)
}

module.exports = config
