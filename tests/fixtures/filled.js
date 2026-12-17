setTimeout(async () => {
  const article = document.getElementById('content');
  const { paragraphs } = await (await fetch('filled.json')).json();
  for (const text of paragraphs) {
    const paragraph = document.createElement('p');
    paragraph.textContent = text;
    article.append(paragraph);
  }
  setTimeout(() => {
    const last = document.createElement('p');
    last.textContent = 'The last paragraph, written after the others, ends the page, which is whole only once its script is done.';
    article.append(last);
  }, 400);
}, 300);
