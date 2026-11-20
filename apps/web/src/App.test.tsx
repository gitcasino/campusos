import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const readSource = (relativePath: string) =>
  readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8');

describe('provisioning surface removal', () => {
  it('does not expose signup, account management, or profile creation in the web app', () => {
    const appSource = readSource('./App.tsx');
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
