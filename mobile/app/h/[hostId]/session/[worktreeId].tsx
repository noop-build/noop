import { withWorkspaceRoute } from '../../../../src/navigation/workspace-route'
import { MobileSessionRouteScreen } from '../../../../src/session/MobileSessionRouteScreen'

// Render the native screen: Noop Desktop serves no web bundle.
export default withWorkspaceRoute(function MobileSessionScreen() {
  return <MobileSessionRouteScreen />
})
