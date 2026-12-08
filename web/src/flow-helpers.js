export function subjectTokenAvailable(tokens, kind) {
  return kind === 'id_token' ? Boolean(tokens?.idToken)
    : kind === 'refresh_token' ? Boolean(tokens?.refreshToken)
      : Boolean(tokens?.accessToken);
}

export function traceErrorDetail(body) {
  for (const step of body?.trace || []) {
    const detail = step.response?.body?.details?.find((item) => item.code === 'unauthorized_client');
    if (detail?.message) return detail.message;
  }
  return null;
}
