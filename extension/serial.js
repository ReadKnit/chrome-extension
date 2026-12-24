export function serial(onError = () => {}) {
  let tail = Promise.resolve();
  return (work) => {
    const result = tail.then(() => work());
    tail = result.catch(onError);
    return result;
  };
}
