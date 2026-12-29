import { useEffect, useLayoutEffect, useState } from 'react';
import './index.css';
import Nav from './Nav';
import Landing, { How, Pricing } from './Landing';
import { Footer } from './Footer';
import Home from './Home';
import Connect from './Connect';
import OAuth from './OAuth';
import Explore from './Explore';
import RepoPage from './RepoPage';
import Deploy from './Deploy';
import { parseRepoHash } from './account';
import { useAuth } from './authContext';

// ponytail: hash routes, a handful of pages. No router dep, no host fallback config.
function useHash() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return hash;
}

function Account({ path }) {
  const { ready, configured, authenticated, user, login } = useAuth();

  // Avoid flashing the login prompt before Privy resolves an existing session.
  if (!ready) return <main className="appSplash" role="status">Loading your account…</main>;
  if (!authenticated) {
    return (
      <main className="appSplash">
        <section className="signIn">
          <h1>Sign in</h1>
          {configured
            ? <button className="appSplashBtn" onClick={login} type="button">Sign in</button>
            : <p>Sign-in is unavailable on this build.</p>}
          <a href="#/explore">Explore the registry</a>
        </section>
      </main>
    );
  }
  // Keyed by wallet so switching accounts fully remounts it.
  return <Home key={user?.wallet?.address} path={path} />;
}

export default function App() {
  const hash = useHash();
  const [route, queryString] = hash.split(/\?(.*)/s);
  const isExplore = route === '#/explore' || route === '#/explorer';
  const isAccount = route === '#/account' || route.startsWith('#/account/');
  const isRepo = route.startsWith('#/data/');
  useLayoutEffect(() => {
    const section = /^#[\w-]+$/.test(route) && document.getElementById(route.slice(1));
    if (section) section.scrollIntoView();
    else window.scrollTo(0, 0);
  }, [route]);
  const page =
    route === '#/oauth' ? <OAuth key={hash} query={queryString} /> :
    isAccount ? <Account path={route.split('/').slice(2)} /> :
    isExplore ? <Explore query={new URLSearchParams(queryString).get('q')?.trim() ?? ''} /> :
    // #/connect?app=…&repos=…: any app asking to publish for you (worker/index.js signs for it).
    hash.startsWith('#/connect') ? <Connect /> :
    // #/deploy: self-serve apps in the pool (worker/apps.js). Not linked yet: the plumbing, for testing.
    route === '#/deploy' ? <Deploy /> :
    // #/how, #/pricing: what the landing page leaves out (src/Landing.jsx).
    route === '#/how' ? <How /> :
    route === '#/pricing' ? <main><Pricing /></main> :
    // #/data/<net>/<publisher>/<repo>: one repo's public page, the link a publisher shares.
    hash.startsWith('#/data/') ? <RepoPage key={hash} {...parseRepoHash(hash)} /> :
    <Landing />;

  return (
    <>
      <Nav page={isExplore ? 'explore' : isAccount ? 'account' : isRepo ? 'repo' : 'home'} />
      {page}
      <Footer />
    </>
  );
}
