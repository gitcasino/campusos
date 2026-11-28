import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const readSource = (relativePath: string) =>
  readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8');

const appSource = readSource('./App.tsx');

describe('provisioning surface removal', () => {
  it('does not expose signup, account management, or profile creation in the web app', () => {
    const loginSource = readSource('./pages/Login.tsx');
    const authSource = readSource('./hooks/useAuth.tsx');
    const sidebarSource = readSource('./components/Sidebar.tsx');
    const layoutSource = readSource('./components/Layout.tsx');
    const studentSource = readSource('./pages/Students.tsx');
    const facultySource = readSource('./pages/Faculty.tsx');
    const apiTypes = readSource('./api/types.ts');

    expect(appSource).not.toContain("'/register'");
    expect(appSource).not.toContain('Register');
    expect(appSource).not.toContain("'/accounts'");
    expect(loginSource).not.toContain('/register');
    expect(loginSource).toContain('Accounts are provisioned by the CampusOS developer.');
    expect(authSource).not.toContain('/api/v1/auth/register');
    expect(authSource).not.toContain('register:');
    expect(sidebarSource).not.toContain("'/accounts'");
    expect(layoutSource).not.toContain("'/accounts'");
    expect(studentSource).not.toContain('await post');
    expect(facultySource).not.toContain('await post');
    expect(apiTypes).not.toContain('AdminUser');
  });
});

describe('route code splitting', () => {
  it('keeps Login and Dashboard eager and lazy-loads named page exports', () => {
    expect(appSource).toContain("import { Login } from './pages/Login'");
    expect(appSource).toContain("import { Dashboard } from './pages/Dashboard'");
    expect(appSource).toContain("lazy(() => import('./pages/Timetable').then(({ TimetablePage }) => ({ default: TimetablePage })))");
    expect(appSource).toContain("lazy(() => import('./pages/Offerings').then(({ OfferingsPage }) => ({ default: OfferingsPage })))");
    expect(appSource).not.toContain("import { TimetablePage } from './pages/Timetable'");
  });
});

describe('shell accessibility', () => {
  const layoutSource = readSource('./components/Layout.tsx');
  const appCss = readSource('./styles/app.css');

  it('wraps the outlet in a single Suspense boundary with a hidden status fallback', () => {
    expect(layoutSource.match(/<Suspense/g)).toHaveLength(1);
    expect(layoutSource).toContain('<Suspense fallback={<span role="status" aria-live="polite" className="sr-only">');
    expect(layoutSource).toContain('<Outlet />');
    expect(layoutSource).not.toContain('id="mainContent"');
    expect(appSource).toContain('role="status" aria-live="polite" className="sr-only"');
  });

  it('adds a skip link that stays visually hidden until focused', () => {
    expect(layoutSource).toContain('<a className="skip-link" href="#mainContent">Skip to main content</a>');
    expect(appCss).toContain('.skip-link {');
    expect(appCss).toContain('.skip-link:focus {');
  });
});

describe('reference fetches', () => {
  it('role-gates timetable reference loads to admins', () => {
    const timetableSource = readSource('./pages/Timetable.tsx');
    expect(timetableSource).toContain("'/api/v1/academic/courses', { enabled: isAdmin }");
    expect(timetableSource).toContain("filters: { isActive: 'true' }, enabled: isAdmin");
  });

  it('aborts stale navbar search requests', () => {
    const navbarSource = readSource('./components/Navbar.tsx');
    expect(navbarSource).toContain('const controller = new AbortController();');
    expect(navbarSource).toContain('{ signal: controller.signal }');
    expect(navbarSource).toContain('controller.abort();');
    expect(navbarSource).toContain('isAbortError(err)');
  });
});

describe('optimized local assets', () => {
  it('uses WebP sources with PNG fallbacks and intrinsic dimensions', () => {
    const sidebarSource = readSource('./components/Sidebar.tsx');
    const loginSource = readSource('./pages/Login.tsx');

    expect(sidebarSource).toContain("import brand520Webp from '../assets/campusos_brand_520.webp'");
    expect(sidebarSource).toContain('srcSet={`${brand520Png} 520w, ${brand1040Png} 1040w`}');
    expect(sidebarSource).toContain('width={520}');
    expect(loginSource).toContain("import logo102Webp from '../assets/campusos_logo_102.webp'");
    expect(loginSource).toContain('srcSet={`${logo102Png} 102w, ${logo204Png} 204w`}');
    expect(loginSource).toContain('height={112}');
  });

  it('ships multi-size local icons without a runtime image dependency', () => {
    const indexHtml = readSource('../index.html');
    const packageJson = readSource('../package.json');

    expect(indexHtml).toContain('href="/favicon.ico"');
    expect(indexHtml).toContain('href="/favicon-16x16.png"');
    expect(indexHtml).toContain('href="/favicon-32x32.png"');
    expect(indexHtml).toContain('href="/favicon-48x48.png"');
    expect(indexHtml).toContain('href="/apple-touch-icon.png"');
    expect(packageJson).not.toContain('sharp');
    expect(packageJson).not.toContain('image-js');
  });
});
