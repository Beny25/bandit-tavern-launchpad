import { lazy, Suspense, useEffect, useState } from 'react';
import { Shell, type Route } from './components/Shell';

const Discover = lazy(() => import('./pages/Discover'));
const Create = lazy(() => import('./pages/Create'));
const Portfolio = lazy(() => import('./pages/Portfolio'));
const TokenDetail = lazy(() => import('./pages/TokenDetail'));

function parseRoute(hash: string): Route {
  const path = hash.replace(/^#/, '') || '/';
  if (path === '/' || path === '') return { page: 'discover' };
  if (path === '/create') return { page: 'create' };
  if (path === '/portfolio') return { page: 'portfolio' };
  const m = path.match(/^\/token\/(0x[0-9a-fA-F]{40})$/);
  if (m) return { page: 'token', token: m[1] };
  if (path.startsWith('/token/')) return { page: 'token', token: path.slice('/token/'.length) };
  return { page: 'discover' };
}

export default function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  useEffect(() => {
    const onChange = () => {
      setRoute(parseRoute(window.location.hash));
      window.scrollTo({ top: 0 });
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);

  return (
    <Shell route={route}>
      <Suspense fallback={<div className="section narrow"><p className="muted" aria-busy="true">Pouring…</p></div>}>
        {route.page === 'discover' ? <Discover /> : null}
        {route.page === 'create' ? <Create /> : null}
        {route.page === 'portfolio' ? <Portfolio /> : null}
        {route.page === 'token' ? <TokenDetail token={route.token} /> : null}
      </Suspense>
      {route.page === 'token' ? (
        <div className="sticky-trade-bar">
          <span className="muted small">Live on GIWA Sepolia · you sign every transaction</span>
          <button type="button" className="btn btn-gold" onClick={() => document.getElementById('trade')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>Trade panel</button>
        </div>
      ) : null}
    </Shell>
  );
}
