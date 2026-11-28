import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { and, eq, gt } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { account, session as sessionTable, user } from '@campusos/db';
import { isUserDisabled } from '../../src/repositories/accounts';
import { getUserByEmail } from '../../src/repositories/people';
import { createSession, postgresUrl, type LocalSession } from './db';

let session: LocalSession | undefined;

beforeAll(() => {
  process.env.DATABASE_URL = postgresUrl();
  session = createSession();
});

afterAll(async () => {
  await session?.close();
});

async function provisionCredentialUser(disabledAt: Date | null = null) {
  const id = randomUUID();
  const email = `auth-${randomUUID()}@example.test`;
  const password = 'provisioned-password';

  await session!.db.insert(user).values({
    id,
    name: 'Provisioned User',
    email,
    role: 'student',
    emailVerified: true,
    disabledAt,
  });
  await session!.db.insert(account).values({
    id: randomUUID(),
    accountId: id,
    providerId: 'credential',
    userId: id,
    password: await hashPassword(password),
  });

  return { id, email, password };
}

async function provisionSession(userId: string, expiresAt: Date) {
  const token = `session-${randomUUID()}`;
  await session!.db.insert(sessionTable).values({
    id: randomUUID(),
    token,
    userId,
    expiresAt,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  return token;
}

function findActiveSession(token: string) {
  return session!.db
    .select()
    .from(sessionTable)
    .where(and(eq(sessionTable.token, token), gt(sessionTable.expiresAt, new Date())))
    .limit(1);
}

describe('authentication security at the PostgreSQL boundary', () => {
  it('finds a manually provisioned credential user with mixed-case input and verifies the stored hash', async () => {
    const provisioned = await provisionCredentialUser();

    const found = await getUserByEmail(
      session!.db,
      provisioned.email.toUpperCase()
    );
    expect(found?.id).toBe(provisioned.id);
    expect(found?.disabledAt).toBeNull();

    const rows = await session!.db
      .select()
      .from(account)
      .where(eq(account.userId, provisioned.id))
      .limit(1);
    expect(rows[0]?.password).toBeTruthy();
    await expect(
      verifyPassword({ hash: rows[0]!.password!, password: provisioned.password })
    ).resolves.toBe(true);
  });

  it('returns the disabled flag when the email casing and surrounding whitespace differ', async () => {
    const provisioned = await provisionCredentialUser(new Date());

    const found = await getUserByEmail(
      session!.db,
      ` ${provisioned.email.toUpperCase()} `
    );

    expect(found?.id).toBe(provisioned.id);
    expect(found?.disabledAt).toBeInstanceOf(Date);
  });

  it('resolves only unexpired session rows from PostgreSQL', async () => {
    const provisioned = await provisionCredentialUser();
    const activeToken = await provisionSession(
      provisioned.id,
      new Date(Date.now() + 60_000)
    );
    const expiredToken = await provisionSession(
      provisioned.id,
      new Date(Date.now() - 60_000)
    );

    expect(await findActiveSession(activeToken)).toHaveLength(1);
    expect(await findActiveSession(expiredToken)).toHaveLength(0);
  });

  it('keeps disabled-user sessions blocked at the account check until revoked', async () => {
    const provisioned = await provisionCredentialUser(new Date());
    const token = await provisionSession(
      provisioned.id,
      new Date(Date.now() + 60_000)
    );

    expect(await findActiveSession(token)).toHaveLength(1);
    expect(await isUserDisabled(session!.db, provisioned.id)).toBe(true);

    await session!.db.delete(sessionTable).where(eq(sessionTable.token, token));
    expect(await findActiveSession(token)).toHaveLength(0);
  });
});
