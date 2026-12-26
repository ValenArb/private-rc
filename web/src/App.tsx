import { useEffect, useRef } from 'react';
import { createBrowserRouter, Link, Navigate, Outlet, RouterProvider, useLocation, useRouteError } from 'react-router-dom';
import { Toasts, UpdatePrompt } from './components/Overlays';
import { ReauthHost } from './components/ReauthDialog';
import { Shell } from './components/Shell';
import { Alert, Button, ConfirmHost, Empty, Loading } from './components/ui';
import { errorText } from './lib/api';
import { loginPath } from './lib/redirect';
import { loadAuth, useStore } from './lib/store';
import { DevicePage } from './pages/DevicePage';
import { Enroll } from './pages/Enroll';
import { Home, SessionsPage } from './pages/Home';
import { Login } from './pages/Login';
import { NewSession } from './pages/NewSession';
import { Notifications } from './pages/Notifications';
import { Pair } from './pages/Pair';
import { Security } from './pages/Security';
import { SessionPage } from './pages/SessionPage';
import { Settings } from './pages/Settings';

function Root() {
  useEffect(() => { void loadAuth(); }, []);
  return (
    <>
      <Outlet />
      <ConfirmHost />
      <ReauthHost />
      <Toasts />
      <UpdatePrompt />
    </>
  );
}

function AuthReady() {
  const auth = useStore((state) => state.auth);
  const error = useStore((state) => state.authError);
  if (auth) return <Outlet />;
  return (
    <main className="gate">
      {error === null ? <Loading label="Conectando…" /> : (
        <div className="gate-card"><h1>Private RC</h1><Alert>{errorText(error)}</Alert><Button variant="primary" onClick={() => void loadAuth()}>Reintentar</Button></div>
      )}
    </main>
  );
}

function Private() {
  const authenticated = useStore((state) => state.auth?.authenticated);
  const { pathname, search, hash } = useLocation();
  if (!authenticated) return <Navigate to={loginPath(pathname + search + hash)} replace />;
  return <Shell />;
}

function Crash() {
  const error = useRouteError();
  const logged = useRef(false);
  if (!logged.current) {
    logged.current = true;
    console.error(error);
  }
  return (
    <main className="gate"><div className="gate-card"><h1>Algo se rompió</h1><p>La app tuvo un error inesperado. Tus sesiones siguen corriendo en los equipos.</p>
      <Button variant="primary" onClick={() => location.reload()}>Recargar</Button></div></main>
  );
}

const NotFound = () => <Empty icon="search" title="Esa página no existe"><Link className="btn btn-secondary" to="/">Ir al inicio</Link></Empty>;

const router = createBrowserRouter([{
  element: <Root />,
  errorElement: <Crash />,
  children: [
    {
      element: <AuthReady />,
      children: [
        { path: '/login', element: <Login /> },
        { path: '/enroll', element: <Enroll /> },
        {
          element: <Private />,
          children: [
            { path: '/', element: <Home /> },
            { path: '/sessions', element: <SessionsPage /> },
            { path: '/sessions/new', element: <NewSession /> },
            { path: '/sessions/:id', element: <SessionPage /> },
            { path: '/devices', element: <Navigate to="/" replace /> },
            { path: '/devices/:id', element: <DevicePage /> },
            { path: '/notifications', element: <Notifications /> },
            { path: '/pair', element: <Pair /> },
            { path: '/settings', element: <Settings /> },
            { path: '/settings/security', element: <Security /> },
            { path: '*', element: <NotFound /> },
          ],
        },
      ],
    },
  ],
}]);

export const App = () => <RouterProvider router={router} />;
