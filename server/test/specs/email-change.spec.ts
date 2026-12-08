import { anonymous, context, createAccount, login, loginAsAdmin, unique } from '../support/api';
import { waitForMail } from '../support/control';

/**
 * A login address moved from the account screen, from the request to the next
 * sign-in.
 *
 * The suite's install confirms no addresses, so the change takes at once; the
 * code a confirming install mails, and what it refuses, are the unit spec's.
 */

describe('moving the login address', () => {
  it('signs in with the new address only, ends every other session and tells the old address', async () => {
    const user = await createAccount('moving');
    const elsewhere = await login(user.username, user.password);
    const moved = `${unique('moved')}@test.invalid`;

    const answer = await user.client
      .put('/v1/me/email')
      .send({ currentPassword: user.password, email: ` ${moved} ` })
      .expect(200);

    expect(answer.body).toMatchObject({ email: moved, pendingEmail: null, emailKept: false });
    await user.client.get('/v1/me').expect(200);
    await elsewhere.client.get('/v1/me').expect(401);
    await expect(login(moved, user.password)).resolves.toBeDefined();
    await expect(login(user.username, user.password)).rejects.toThrow();

    const notice = await waitForMail(one => one.to.includes(user.username));
    expect(notice.body).toContain(moved);
  });

  it('refuses a wrong password, the same address, a taken one and one that is no address, each by its name', async () => {
    const user = await createAccount('refusing');
    const other = await createAccount('occupying');
    const change = (body: object) => user.client.put('/v1/me/email').send(body);

    expect((await change({ currentPassword: 'not it', email: `${unique('x')}@test.invalid` }).expect(401)).body.code).toBe('current_password_wrong');
    expect((await change({ currentPassword: user.password, email: user.username.toUpperCase() }).expect(422)).body.code).toBe('email_unchanged');
    expect((await change({ currentPassword: user.password, email: other.username }).expect(409)).body.code).toBe('email_taken');
    const invalid = await change({ currentPassword: user.password, email: 'no address' }).expect(400);
    expect(invalid.body.errors).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'email' })]));

    expect((await user.client.get('/v1/me').expect(200)).body.email).toBe(user.username);
  });

  it('keeps the address of the account the install names', async () => {
    const admin = await loginAsAdmin();

    expect((await admin.client.get('/v1/me').expect(200)).body.emailKept).toBe(true);
    const kept = await admin.client
      .put('/v1/me/email')
      .send({ currentPassword: context.admin.password, email: `${unique('admin')}@test.invalid` })
      .expect(409);
    expect(kept.body.code).toBe('admin_address_kept');
  });

  it('answers a code nobody mailed with the same nothing, and drops a change that is not waiting', async () => {
    const unknown = await anonymous().post('/v1/email-changes/00000000-0000-4000-8000-000000000000/redemptions').expect(404);
    expect(unknown.body.code).toBe('email_change_unknown');

    const user = await createAccount('dropping');
    await user.client.delete('/v1/me/email-change').expect(204);
  });
});
