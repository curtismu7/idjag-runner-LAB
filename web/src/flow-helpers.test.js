import { describe, expect, it } from 'vitest';
import { subjectTokenAvailable, traceErrorDetail } from './flow-helpers.js';

describe('flow empty states', () => {
  it('requires the selected Act 1 subject token before Act 2', () => {
    expect(subjectTokenAvailable(null, 'id_token')).toBe(false);
    expect(subjectTokenAvailable({ idToken: null }, 'id_token')).toBe(false);
    expect(subjectTokenAvailable({ idToken: {} }, 'id_token')).toBe(true);
    expect(subjectTokenAvailable({ idToken: {} }, 'access_token')).toBe(false);
    expect(subjectTokenAvailable({ idToken: {} }, 'refresh_token')).toBe(false);
    expect(subjectTokenAvailable({ refreshToken: {} }, 'refresh_token')).toBe(true);
    expect(subjectTokenAvailable({ accessToken: {} }, 'access_token')).toBe(true);
  });

  it('extracts the actionable part of a nested pi.flow authorization refusal', () => {
    const body = { trace: [{ response: { status: 400, body: { details: [{ code: 'unauthorized_client', message: 'OAuth client is not allowed to initiate authentication API flow via the pi.flow response mode' }] } } }] };
    expect(traceErrorDetail(body)).toBe('OAuth client is not allowed to initiate authentication API flow via the pi.flow response mode');
    expect(traceErrorDetail({})).toBeNull();
  });
});

it('TraceTab uses the read-only trace endpoint and never calls an act when no trace exists', async () => {
  const React = (await import('react')).default;
  const { render, screen, fireEvent } = await import('@testing-library/react');
  const { default: TraceTab } = await import('./TraceTab.jsx');
  const { default: FlowTab } = await import('./FlowTab.jsx');
  const { vi } = await import('vitest');
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ trace: [] }) });
  vi.stubGlobal('fetch', fetchMock);
  render(React.createElement(TraceTab));
  fireEvent.click(screen.getByRole('button', { name: 'Last redeem' }));
  expect(await screen.findByText('No trace available. Redeem the ID-JAG in Act 3 first.')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][0]).toBe('/api/trace/last');
  expect(fetchMock.mock.calls.some(([path]) => path.includes('/api/flow/'))).toBe(false);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  const forbiddenFetch = vi.fn();
  vi.stubGlobal('fetch', forbiddenFetch);
  render(React.createElement(FlowTab));
  expect(screen.getByRole('button', { name: 'Run Act 2' })).toHaveProperty('disabled', true);
  expect(screen.getByText('Sign in with Act 1 first to provide the subject token for Act 2.')).toBeTruthy();
  vi.unstubAllGlobals();
});
