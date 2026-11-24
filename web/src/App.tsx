import { BrowserRouter, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from "react-router";
import { JobFlow } from "./engineer/JobFlow";
import { Today } from "./engineer/Today";
import { DataBrowser } from "./pages/DataBrowser";
import { ManagerHome } from "./manager/Home";
import { InvoiceView } from "./manager/InvoiceView";
import { SiteRecord } from "./manager/SiteRecord";
import { Board } from "./board/Board";
import { InvoiceRecord, JobRecord } from "./records/Records";

const ROLES = [
  { path: "/engineer", label: "Engineer" },
  { path: "/manager", label: "Client manager" },
  { path: "/board", label: "Board" },
  { path: "/auditor", label: "Auditor" },
  { path: "/data", label: "Data" },
] as const;

function Header() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const active = ROLES.find((r) => pathname.startsWith(r.path))?.path ?? "/engineer";
  return (
    <header className="sticky top-0 z-30 border-b border-ink-700/60 bg-ink-950/85 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-[1600px] items-center gap-3 px-4 sm:px-6">
        <NavLink to="/engineer" className="flex items-center gap-2.5">
          <span className="size-2.5 rounded-full bg-teal-400 shadow-[0_0_12px_var(--color-teal-400)]" />
          <span className="font-semibold tracking-tight">Northgate FM</span>
        </NavLink>
        <span className="hidden text-xs text-mist-400 sm:inline">Demo</span>
        {/* Phone: compact picker. Wider: segmented control. */}
        <label className="ml-auto sm:hidden">
          <span className="sr-only">Role</span>
          <select value={active} onChange={(e) => navigate(e.target.value)}
            className="min-h-11 rounded-full border border-ink-700 bg-ink-900 px-3 text-sm">
            {ROLES.map((r) => <option key={r.path} value={r.path}>{r.label}</option>)}
          </select>
        </label>
        <nav className="ml-auto hidden rounded-full border border-ink-700 bg-ink-900 p-1 sm:flex" aria-label="Role switcher">
          {ROLES.map((r) => (
            <NavLink key={r.path} to={r.path}
              className={`flex min-h-9 items-center rounded-full px-4 text-sm transition ${active === r.path ? "bg-ink-700 text-teal-400" : "text-mist-300 hover:text-mist-100"}`}>
              {r.label}
            </NavLink>
          ))}
        </nav>
      </div>
    </header>
  );
}

function ComingSoon({ role, prompt }: { role: string; prompt: number }) {
  return (
    <div className="mx-auto grid max-w-md place-items-center px-4 py-24 text-center">
      <p className="text-sm text-mist-400">{role}</p>
      <h1 className="mt-1 text-2xl font-semibold">Coming in Prompt {prompt}</h1>
      <p className="mt-2 text-sm text-mist-300">This role's screens aren't built yet. Switch to Engineer to see Sam Patel's day.</p>
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <div className="min-h-dvh">
        <Header />
        <Routes>
          <Route path="/" element={<Navigate to="/engineer" replace />} />
          <Route path="/engineer" element={<Today />} />
          <Route path="/engineer/jobs/:id" element={<JobFlow />} />
          <Route path="/manager" element={<ManagerHome />} />
          <Route path="/manager/invoices/:id" element={<InvoiceView />} />
          <Route path="/manager/sites/:id" element={<SiteRecord />} />
          <Route path="/board" element={<Board />} />
          <Route path="/records/jobs/:ref" element={<JobRecord />} />
          <Route path="/records/invoices/:number" element={<InvoiceRecord />} />
          <Route path="/auditor" element={<ComingSoon role="Auditor" prompt={5} />} />
          <Route path="/data" element={<DataBrowser />} />
          <Route path="*" element={<Navigate to="/engineer" replace />} />
        </Routes>
      </div>
    </BrowserRouter>
  );
}
