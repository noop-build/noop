import { WorkspaceDetailPlaceholder } from '../../../src/components/WorkspaceDetailPlaceholder'
import { HostScreen } from '../../../src/host-screen/HostScreen'
import { useResponsiveLayout } from '../../../src/layout/responsive-layout'

// Render the native screen: Noop Desktop serves no web bundle. On wide layouts the host layout draws the native sidebar.
export default function HostWorktreeRoute() {
  const { isWideLayout } = useResponsiveLayout()
  return isWideLayout ? <WorkspaceDetailPlaceholder /> : <HostScreen />
}
