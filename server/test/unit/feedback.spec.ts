import { jest } from '@jest/globals';
import type { FeedbackCreate } from '@fg2/shared-types/v1';
import { feedbackChannelOf } from '@modules/v1/feedback/feedback-channel';
import { FeedbackCaller, FeedbackService } from '@modules/v1/feedback/feedback.service';

const CHANNEL = { url: 'https://feedback.example/api/feedback', repository: 'owner/repo' };
const CALLER = { userId: 'u1', isAdmin: false, isDemo: false, demoOwnerId: null, shareToken: null, forMcp: true } as FeedbackCaller;
const REPORT: FeedbackCreate = { kind: 'feature', title: 'A darker night', text: 'The screen is too bright at night.' };

const serviceWith = (channel: typeof CHANNEL | null, handle = 'grower') =>
  new FeedbackService(
    { channel },
    { appUrlExternal: 'https://app.example' } as never,
    { require: async () => ({ id: 'u1', handle }) } as never,
    {} as never,
    {} as never,
  );

const answering = (status: number, body: unknown) =>
  jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(body), { status }));

afterEach(() => jest.restoreAllMocks());

describe('where feedback goes', () => {
  it('is read from the tag that loads the form, as the widget reads it', () => {
    const tag = (rest: string) => `<script async src='https://other.example/stats.js'></script><script ${rest}></script>`;
    expect(feedbackChannelOf(tag(`src='https://feedback.example/widget.v1.63.0.js' data-repo='owner/repo' data-button='false'`))).toEqual(CHANNEL);
    expect(feedbackChannelOf(tag(`data-repo="owner/repo" src="https://feedback.example/widget.js"`))).toEqual(CHANNEL);
    expect(feedbackChannelOf(tag(`src=https://cdn.example/x.js data-repo=owner/repo data-api-url=https://feedback.example/api`))).toEqual(CHANNEL);
  });

  it('is nowhere without such a tag', () => {
    for (const markup of [
      '',
      `<script src='https://other.example/stats.js'></script>`,
      `<script src='https://feedback.example/widget.js' data-repo='nonsense'></script>`,
      `<script src='https://feedback.example/other.js' data-repo='owner/repo'></script>`,
      `<!-- off for now: <script src='https://feedback.example/widget.js' data-repo='owner/repo'></script> -->`,
    ]) {
      expect(feedbackChannelOf(markup)).toBeNull();
    }
  });
});

describe('a report', () => {
  it('is sent as it was shown, and answers the issue it became', async () => {
    const service = serviceWith(CHANNEL);
    const fetched = answering(200, { success: true, issueUrl: 'https://github.com/owner/repo/issues/1' });
    const shown = await service.preview(CALLER, REPORT);
    expect(fetched).not.toHaveBeenCalled();
    expect(shown.text).toContain('- app: https://app.example');

    expect(await service.send(CALLER, REPORT)).toEqual({ url: 'https://github.com/owner/repo/issues/1' });
    const [url, request] = fetched.mock.calls[0];
    expect(url).toBe(CHANNEL.url);
    expect(JSON.parse(String(request?.body))).toMatchObject({
      repo: 'owner/repo',
      title: shown.title,
      description: shown.text,
      category: 'feature',
    });
  });

  it('names the account unless that is not wanted', async () => {
    const service = serviceWith(CHANNEL);
    expect((await service.preview(CALLER, REPORT)).text).toContain('- user: u1 · grower');
    expect((await service.preview(CALLER, { ...REPORT, withAccount: false })).text).not.toMatch(/u1|grower/);
    const old = await serviceWith(CHANNEL, 'grower@example.test').preview(CALLER, REPORT);
    expect(old.text).toContain('- user: u1\n');
    expect(old.text).not.toContain('example.test');
  });

  it('may name a profile and a page, which open nothing by themselves', async () => {
    for (const text of [
      'My profile https://app.example/@max.grow shows nothing',
      'The page of `@max.grow` is empty, "@max.grow" too',
      'On https://app.example/spaces/abc?device=d1&day=3 the chart is empty, 25@60 % is wrong',
    ]) {
      await expect(serviceWith(CHANNEL).preview(CALLER, { ...REPORT, text })).resolves.toBeDefined();
    }
  });

  it('is refused where there is no service, where it holds what is private, and for a demo', async () => {
    const problem = (code: string) => expect.objectContaining({ problem: expect.objectContaining({ code }) });
    await expect(serviceWith(null).preview(CALLER, REPORT)).rejects.toEqual(problem('feedback_unavailable'));
    await expect(serviceWith(CHANNEL).preview({ ...CALLER, isDemo: true }, REPORT)).rejects.toEqual(problem('no_account'));
    for (const text of [
      'Write to grower@example.test about it',
      `My token is tc_${'a'.repeat(40)}`,
      'The camera is rtsp://me:secret@192.0.2.1/live',
      'It is rtsp://me:se/cret@192.0.2.1/live',
      'At http://192.0.2.1/snap.jpg?user=me&pwd=secret',
      'The invitation https://app.example/join/AbCdEf123456 leads nowhere',
      'My link https://app.example/shared/AbCdEf1234567890 is empty',
      'It stops at https://app.example/connect?code=abc123',
    ]) {
      await expect(serviceWith(CHANNEL).preview(CALLER, { ...REPORT, text })).rejects.toEqual(problem('feedback_private'));
    }
  });

  it('says so when the service takes no more, refuses, or does not answer', async () => {
    const problem = (code: string) => expect.objectContaining({ problem: expect.objectContaining({ code }) });
    const service = serviceWith(CHANNEL);
    answering(429, {});
    await expect(service.send(CALLER, REPORT)).rejects.toEqual(problem('feedback_busy'));
    // The issue may exist by then, so neither of these may read like a no.
    answering(500, { code: 'ISSUE_CREATION_FAILED' });
    await expect(service.send(CALLER, REPORT)).rejects.toEqual(problem('feedback_unanswered'));
    answering(200, 'cut off');
    await expect(service.send(CALLER, REPORT)).rejects.toEqual(problem('feedback_unanswered'));
    answering(403, { code: 'APP_NOT_INSTALLED' });
    await expect(service.send(CALLER, REPORT)).rejects.toEqual(problem('feedback_refused'));
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('timeout'));
    await expect(service.send(CALLER, REPORT)).rejects.toEqual(problem('feedback_unanswered'));
  });
});
