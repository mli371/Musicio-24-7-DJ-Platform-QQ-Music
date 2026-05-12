export function createFishError(status, body = '') {
  const parsed = parseFishBody(body);
  const rawMessage = parsed?.message || parsed?.error || body;
  const message = friendlyFishMessage(status, rawMessage);
  const error = new Error(message);
  error.status = status;
  error.fishMessage = rawMessage;
  return error;
}

function friendlyFishMessage(status, rawMessage = '') {
  const text = String(rawMessage);

  if (status === 402 || /insufficient balance/i.test(text)) {
    return 'Fish API 余额不足（402）。需要在 Fish Audio 账户充值或领取/激活免费额度后，才能试听和合成语音。';
  }

  if (status === 401) {
    return 'Fish API Key 无效或已过期，请重新保存 API Key。';
  }

  if (status === 403) {
    return '当前 Fish API Key 没有访问这个声音模型的权限，请换一个公开声音或检查账户权限。';
  }

  if (status === 404) {
    return '没有找到这个 Fish 声音模型，请换一个声音再试。';
  }

  return `Fish Audio API error ${status}: ${text.slice(0, 160)}`;
}

function parseFishBody(body) {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}
