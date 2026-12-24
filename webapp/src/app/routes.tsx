import { createBrowserRouter, Navigate, Outlet, type RouteObject } from 'react-router';
import { AppShell } from './shell/AppShell';
import { BARE, WIDE } from './shell/bare';
import { LinkEnded, OldDevice, OldLogin, OpenDemo } from './OldAddresses';
import { RequireSession } from './RequireSession';
import { RouteError } from './RouteError';
import { Activate } from '@/screens/Activate';
import { ConfirmEmail } from '@/screens/ConfirmEmail';
import { AddCamera } from '@/screens/camera/add/AddCamera';
import { AdminOnly } from '@/screens/admin/AdminOnly';
import { Users as AdminUsers } from '@/screens/admin/Users';
import { Alerts } from '@/screens/Alerts';
import { CameraPage } from '@/screens/camera/CameraPage';
import { CameraPictures } from '@/screens/camera/pictures/CameraPictures';
import { Claim } from '@/screens/claim/Claim';
import { Connect } from '@/screens/connect/Connect';
import { Demo } from '@/screens/admin/Demo';
import { DeviceDiagnosis } from '@/screens/admin/DeviceDiagnosis';
import { DevicePage, SocketPage } from '@/screens/devices/DevicePage';
import { FirmwareScreen } from '@/screens/admin/Firmware';
import { Fleet } from '@/screens/admin/Fleet';
import { CurrentGrow } from '@/screens/grow/CurrentGrow';
import { GrowPage } from '@/screens/grow/GrowPage';
import { Grows } from '@/screens/grow/Grows';
import { JoinRoute } from '@/screens/join/JoinRoute';
import { LogRoute } from '@/log/LogRoute';
import { Me } from '@/screens/Me';
import { About } from '@/screens/me/about/About';
import { News } from '@/screens/me/news/News';
import { ApiTokens } from '@/screens/me/api-tokens/ApiTokens';
import { Assistants } from '@/screens/me/assistants/Assistants';
import { Account } from '@/screens/me/account/Account';
import { Appearance } from '@/screens/me/appearance/Appearance';
import { DiarySetting } from '@/screens/me/diary/DiarySetting';
import { Privacy } from '@/screens/me/privacy/Privacy';
import { Premium } from '@/screens/me/premium/Premium';
import { SHARE_LINKS } from '@/app/places';
import { Schemes } from '@/screens/me/schemes/Schemes';
import { Following } from '@/screens/me/sharing/Following';
import { ShareLinks } from '@/screens/me/sharing/ShareLinks';
import { Measurements } from '@/screens/grow/measurements/Measurements';
import { NewGrowRoute } from '@/screens/grow/new/NewGrowRoute';
import { NotFound } from '@/screens/NotFound';
import { PlantPage } from '@/screens/grow/plant/PlantPage';
import { ControlTab } from '@/screens/place/ControlTab';
import { EditPlace } from '@/screens/place/EditPlace';
import { PlaceMembers } from '@/screens/place/PlaceMembers';
import { RemovePlace } from '@/screens/place/RemovePlace';
import { Notifications } from '@/screens/notifications/Notifications';
import { PublicGrowRoute } from '@/screens/public/PublicGrowRoute';
import { PublicProfileRoute } from '@/screens/public/PublicProfileRoute';
import { Recover } from '@/screens/Recover';
import { SharedRoute } from '@/screens/public/SharedRoute';
import { SignIn } from '@/screens/SignIn';
import { PrivacyStatement } from '@/screens/PrivacyStatement';
import { SignUp } from '@/screens/SignUp';
import { Start, StartOfPlace } from '@/screens/start/Start';
import { Tasks } from '@/screens/Tasks';
import { Timeline } from '@/screens/Timeline';

/** The route every screen behind the session stands under, by which an address is known to need one before anything renders. */
export const SESSION_ROUTE = 'session';

/** Every screen behind the session, in the shell: the table a test can lay under the shell on its own. */
export const screens: RouteObject[] = [
  { index: true, element: <Start /> },
  { path: 'timeline', element: <Timeline />, handle: WIDE },
  { path: 'control/:page?', element: <ControlTab /> },
  { path: 'log', element: <LogRoute /> },
  // No list of devices stands here - they are found under Steuerung - and without this the address would be read as somebody's handle.
  { path: 'devices', element: <NotFound /> },
  // The page "Graphen" went with Verlauf; its address is nothing now, said inside the app and not as a profile nobody has.
  { path: 'charts', element: <NotFound /> },
  { path: 'devices/:deviceId/sockets/:socket', element: <SocketPage /> },
  { path: 'devices/:deviceId/:page?', element: <DevicePage /> },
  // One task each, with one way on and one way out: drawn without the bar.
  { path: 'claim', element: <Claim />, handle: BARE },
  // A program asking for a key to the account (`GET /oauth/authorize` sends the browser here); the query is the request.
  { path: 'connect', element: <Connect />, handle: BARE },
  { path: 'cameras/add', element: <AddCamera /> },
  { path: 'cameras/:cameraId', element: <CameraPage /> },
  { path: 'cameras/:cameraId/pictures', element: <CameraPictures /> },
  { path: 'tasks', element: <Tasks /> },
  { path: 'me', element: <Me /> },
  { path: 'me/notifications', element: <Notifications /> },
  { path: 'me/privacy', element: <Privacy /> },
  { path: 'me/premium', element: <Premium /> },
  { path: 'me/appearance', element: <Appearance /> },
  { path: 'me/diary', element: <DiarySetting /> },
  { path: 'me/account', element: <Account /> },
  { path: 'me/api-tokens', element: <ApiTokens /> },
  { path: 'me/assistants', element: <Assistants /> },
  { path: 'me/news', element: <News /> },
  { path: 'me/about', element: <About /> },
  {
    path: 'admin',
    element: (
      <AdminOnly>
        <Outlet />
      </AdminOnly>
    ),
    children: [
      { path: 'fleet', element: <Fleet /> },
      { path: 'devices/:deviceId', element: <DeviceDiagnosis /> },
      { path: 'firmware', element: <FirmwareScreen /> },
      { path: 'users', element: <AdminUsers /> },
      { path: 'demo', element: <Demo /> },
    ],
  },
  { path: 'alerts', element: <Alerts /> },
  { path: 'grow/:tab?', element: <CurrentGrow /> },
  { path: 'grows', element: <Grows /> },
  { path: 'grows/new', element: <NewGrowRoute /> },
  // What belongs to growing without being a grow, behind the doors of "Alle Grows".
  { path: 'grows/schemes', element: <Schemes /> },
  { path: 'grows/share-links', element: <ShareLinks /> },
  { path: 'grows/following', element: <Following /> },
  { path: 'grows/:growId/measurements', element: <Measurements /> },
  { path: 'grows/:growId/plants/:plantId', element: <PlantPage /> },
  { path: 'grows/:growId/:tab?', element: <GrowPage /> },
  { path: 'spaces/:spaceId', element: <StartOfPlace /> },
  { path: 'spaces/:spaceId/edit', element: <EditPlace />, handle: BARE },
  { path: 'spaces/:spaceId/remove', element: <RemovePlace />, handle: BARE },
  { path: 'spaces/:spaceId/members', element: <PlaceMembers /> },
  { path: 'index.html', element: <Navigate to="/" replace /> },
  // The old app's own pages, where bookmarks still point.
  { path: 'list', element: <Navigate to="/" replace /> },
  { path: 'account', element: <Navigate to="/me/account" replace /> },
  { path: 'shares', element: <Navigate to={SHARE_LINKS} replace /> },
  { path: 'diagnostics', element: <Navigate to="/admin/fleet" replace /> },
  { path: '*', element: <NotFound /> },
];

/**
 * The sign-in and sign-up pages, recovery, activation, the public addresses and
 * the old app's addresses (`OldAddresses.tsx` sends them on) sit outside the
 * session gate rather than behind a check inside it, so a stranger who follows
 * a link never sees a frame of the sign-in page. `/@{handle}` is read by the
 * whole-segment `/:handle`, so it ranks below every named route.
 *
 * Inside the gate a static segment outranks the parameter beside it, so
 * `/cameras/add`, `/grows/new` and `plants/...` are never read as an id or a
 * tab, and the old app's bookmarks are sent on in the table above.
 *
 * The two pathless routes with only an error boundary are where a screen that
 * throws stops: the inner one replaces the screen while the shell around it
 * keeps working, the outer one catches what fails outside the shell.
 */
export const router = createBrowserRouter([
  {
    errorElement: <RouteError />,
    children: [
      { path: '/sign-in', element: <SignIn /> },
      { path: '/sign-up', element: <SignUp /> },
      { path: '/privacy', element: <PrivacyStatement /> },
      { path: '/recover', element: <Recover /> },
      { path: '/recover/:token', element: <Recover /> },
      { path: '/activate', element: <Activate /> },
      { path: '/activate/:code', element: <Activate /> },
      { path: '/confirm-email', element: <ConfirmEmail /> },
      { path: '/confirm-email/:code', element: <ConfirmEmail /> },
      { path: '/login', element: <OldLogin /> },
      { path: '/demo', element: <OpenDemo /> },
      { path: '/device/:deviceId/:page?', element: <OldDevice /> },
      { path: '/link-expired', element: <LinkEnded /> },
      { path: '/g/:slug/:tab?', element: <PublicGrowRoute /> },
      { path: '/shared/:token/:tab?', element: <SharedRoute /> },
      { path: '/join', element: <JoinRoute /> },
      { path: '/join/:code', element: <JoinRoute /> },
      { path: '/:handle', element: <PublicProfileRoute /> },
      {
        id: SESSION_ROUTE,
        element: (
          <RequireSession>
            <AppShell />
          </RequireSession>
        ),
        children: [{ errorElement: <RouteError />, children: screens }],
      },
    ],
  },
]);
