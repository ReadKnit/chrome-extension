let asked = Promise.resolve();

export const isOwn = (sender) => [sender.origin, sender.url].every((from) => from === undefined || from.startsWith(location.origin));

async function send(command, details) {
  const started = await chrome.runtime.sendMessage({ to: 'background', command: 'startEngine' });
  if (started?.error) {
    throw new Error(started.error);
  }
  const answer = await chrome.runtime.sendMessage({ to: 'engine', command, ...details });
  if (!answer) throw new Error('The library engine disconnected. Reopen ReadKnit to check the result.');
  if (answer.error) {
    throw Object.assign(new Error(answer.error), { code: answer.code });
  }
  return answer?.value;
}

export function engine(command, details = {}) {
  const answer = asked.then(() => send(command, details));
  asked = answer.catch(() => {});
  return answer;
}

export const engineApart = (command, details = {}) => send(command, details);

export function onEngineChange(refresh) {
  let refreshing = null;
  let again = false;
  const run = () => {
    refreshing = Promise.resolve(refresh()).catch(() => {}).finally(() => {
      refreshing = null;
      if (again) {
        again = false;
        run();
      }
    });
  };
  chrome.runtime.onMessage.addListener((message) => {
    if (message.type !== 'changed') {
      return;
    }
    if (refreshing) {
      again = true;
    } else {
      run();
    }
  });
}
