import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

type Header = { key: string; value: string };

type VercelConfig = {
  services: {
    frontend: {
      headers?: Array<{ source: string; headers: Header[] }>;
    };
  };
};

const vercelConfig = JSON.parse(
  readFileSync(new URL('../../../vercel.json', import.meta.url), 'utf8')
) as VercelConfig;

const indexHtml = readFileSync(
  new URL('../index.html', import.meta.url),
  'utf8'
);

const themeScript = readFileSync(
  new URL('../public/theme-init.js', import.meta.url),
  'utf8'
);

const frontendHeaders = Object.fromEntries(
  (
    vercelConfig.services.frontend.headers?.flatMap(
      (entry) => entry.headers
    ) ?? []
  ).map(({ key, value }) => [key, value])
);

const csp = frontendHeaders['Content-Security-Policy'] ?? '';

describe('deployed frontend security headers', () => {
  it('applies headers only through the frontend service', () => {
    expect(vercelConfig.services.frontend.headers).toEqual([
      expect.objectContaining({ source: '/(.*)' }),
    ]);
  });

  it('enforces a same-origin script and connection policy', () => {
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toMatch(/(?:^|[\s;])\*(?:[\s;]|$)/);
  });

  it('allows only the Google Fonts style and font origins', () => {
    expect(csp).toContain(
      "style-src 'self' https://fonts.googleapis.com"
    );
    expect(csp).toContain(
      "font-src 'self' https://fonts.gstatic.com"
    );
    expect(csp).toContain("img-src 'self' data:");
    expect(csp).toContain("style-src-attr 'unsafe-inline'");
  });

  it('sets transport, framing, MIME and referrer protections', () => {
    expect(frontendHeaders['Strict-Transport-Security']).toBe(
      'max-age=31536000; includeSubDomains'
    );
    expect(frontendHeaders['X-Content-Type-Options']).toBe('nosniff');
    expect(frontendHeaders['X-Frame-Options']).toBe('DENY');
    expect(frontendHeaders['X-XSS-Protection']).toBe('0');
    expect(frontendHeaders['Referrer-Policy']).toBe(
      'strict-origin-when-cross-origin'
    );
    expect(frontendHeaders['Cross-Origin-Opener-Policy']).toBe(
      'same-origin'
    );
    expect(frontendHeaders['Cross-Origin-Resource-Policy']).toBe(
      'same-origin'
    );
    expect(frontendHeaders['Permissions-Policy']).toContain('camera=()');
    expect(frontendHeaders['Permissions-Policy']).toContain(
      'microphone=()'
    );
  });

  it('keeps the theme bootstrap external so CSP needs no inline hash', () => {
    const inlineScripts = [
      ...indexHtml.matchAll(
        /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g
      ),
    ].filter((match) => match[1].trim().length > 0);

    expect(inlineScripts).toEqual([]);
    expect(indexHtml).toContain('<script src="/theme-init.js"></script>');
    expect(themeScript).toContain("localStorage.getItem('theme')");
    expect(themeScript).toContain("setAttribute(\n    'data-theme'");
  });
});
