import { useEffect } from "react";
import { BrowserRouter, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from "react-router";
import { JobFlow } from "./engineer/JobFlow";
import { Today } from "./engineer/Today";
import { DataBrowser } from "./pages/DataBrowser";
import { ManagerHome } from "./manager/Home";
import { InvoiceView } from "./manager/InvoiceView";
import { SiteRecord } from "./manager/SiteRecord";
import { Board } from "./board/Board";
import { InvoiceRecord, JobRecord } from "./records/Records";
import { Auditor } from "./auditor/Auditor";
import { EvidencePack } from "./auditor/Pack";
import { BuildingView } from "./building/BuildingView";
import { DemoOverlay, SettingsButton } from "./settings/Settings";

const ROLES = [
  { path: "/engineer", label: "Engineer" },
  { path: "/manager", label: "Client manager" },
  { path: "/board", label: "Board" },
  { path: "/auditor", label: "Auditor" },
  { path: "/data", label: "Data" },
] as const;

function Header() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const active = pathname.startsWith("/sites/") ? (search.includes("as=engineer") ? "/engineer" : "/manager")
    : pathname.startsWith("/records/") ? "/board" : ROLES.find((r) => pathname.startsWith(r.path))?.path ?? "/engineer";
  return (
    <header className="sticky top-0 z-30 border-b border-ink-700/60 bg-ink-950/85 backdrop-blur print:hidden">
      <div className="mx-auto flex h-16 max-w-[1600px] items-center gap-3 px-4 sm:px-6">
        <NavLink to="/engineer" className="flex min-h-11 items-center gap-2.5" aria-label="Northgate FM home">
          <span className="size-2.5 rounded-full bg-teal-400 shadow-[0_0_12px_var(--color-teal-400)]" />
          <span className="font-semibold tracking-tight">Northgate FM</span>
        </NavLink>
        {/* Phone: compact picker. Tablet and laptop: segmented control. */}
        <label className="ml-auto md:hidden">
          <span className="sr-only">Role</span>
          <select value={active} onChange={(e) => navigate(e.target.value)} className="min-h-11 rounded-full border border-ink-700 bg-ink-900 px-3 text-sm">
            {ROLES.map((r) => <option key={r.path} value={r.path}>{r.label}</option>)}
          </select>
        </label>
        <nav className="ml-auto hidden rounded-full border border-ink-700 bg-ink-900 p-1 md:flex" aria-label="Role switcher">
          {ROLES.map((r) => (
            <NavLink key={r.path} to={r.path}
              className={`flex min-h-11 items-center rounded-full px-4 text-sm transition duration-200 ${active === r.path ? "bg-ink-700 text-teal-400" : "text-mist-300 hover:text-mist-100"}`}>
              {r.label}
            </NavLink>
          ))}
        </nav>
        <SettingsButton />
      </div>
    </header>
  );
}

/** Each screen fades in when the route changes; scroll returns to the top. */
function Screens() {
  const location = useLocation();
  useEffect(() => { window.scrollTo({ top: 0 }); }, [location.pathname]);
  return (
    <div key={location.pathname} className="animate-[fade-in_.28s_var(--ease-calm)]">
      <Routes location={location}>
        <Route path="/" element={<Navigate to="/engineer" replace />} />
        <Route path="/engineer" element={<Today />} />
        <Route path="/engineer/jobs/:id" element={<JobFlow />} />
        <Route path="/manager" element={<ManagerHome />} />
        <Route path="/manager/invoices/:id" element={<InvoiceView />} />
        <Route path="/manager/sites/:id" element={<SiteRecord />} />
        <Route path="/board" element={<Board />} />
        <Route path="/records/jobs/:ref" element={<JobRecord />} />
        <Route path="/records/invoices/:number" element={<InvoiceRecord />} />
        <Route path="/auditor" element={<Auditor />} />
        <Route path="/auditor/packs/:number" element={<EvidencePack />} />
        <Route path="/sites/:id" element={<BuildingView />} />
        <Route path="/data" element={<DataBrowser />} />
        <Route path="*" element={<Navigate to="/engineer" replace />} />
      </Routes>
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <div className="min-h-dvh">
        <Header />
        <Screens />
        <DemoOverlay />
      </div>
    </BrowserRouter>
  );
}
