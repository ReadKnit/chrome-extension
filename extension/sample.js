const chapters = [
  {
    title: 'Reading the tide',
    text: [
      'The first sign of the turning tide was a line of foam. It drew a white thread across the sand, then slipped back through the stones.',
      'I had come down to the shore with a notebook and a plan to draw a map. From the top of the steps I could see two islands, a pier and a pale ribbon of beach. I pencilled in the islands first.',
      '“You’ll need to put the time on that,” said a woman on her way down to the boats. I wrote 8:15 in the corner of the page.',
      'By nine, a causeway had risen out of the water. One of my islands was a hill.',
    ],
  },
  {
    title: 'Along the shore',
    text: [
      'At the foot of the cliff, every pool held a different sky. A hermit crab crossed one of them, carrying a shell twice its size.',
      'I set the notebook on a rock and drew the pool instead. A fringe of sea lettuce made an excellent forest. Three limpets stood in for a village. The crab, by strolling from one side to the other, supplied the road.',
      'A shadow passed across the pool. For a moment the forest closed up, the road stopped moving and even the sky went dark. I looked up in time to see a gull turn into the wind.',
      'When I looked down again the road was going the other way.',
    ],
  },
  {
    title: 'After sunset',
    text: [
      'We followed the beam of the lighthouse home. Between flashes, the only light came from the water breaking at our feet.',
      'At the last bend I stopped to look back. The path across the rocks had disappeared, and the hill was an island again. My first map was good for a few more minutes.',
      'I found the woman from the steps tying up her boat. She turned the pages of my notebook with a wet thumb and paused at the drawing of the pool.',
      '“That’s the one I’d keep,” she said. On the paper, a little blue stain was spreading inland from the edge of the sea.',
    ],
  },
];

const source = JSON.stringify({ sample: 'the-living-coast' });

export async function saveSample(store) {
  const existing = store.books.find((book) => book.source === source);
  if (existing) return existing.id;

  const details = {
    title: 'The Living Coast', author: 'ReadKnit', publisher: 'ReadKnit',
    description: 'Three short sketches from a day on the coast.', lang_code: 'en',
  };
  const document = {
    details, identifier: '', date: { day: 0, month: 0, year: 0 }, assets: [], missing: [],
    sections: chapters.map(({ title, text }) => ({
      title, sections: [],
      attribution: { source: '', author: details.author, site: '', published: '', description: '', language: 'en' },
      blocks: text.map((paragraph) => ({
        type: 'paragraph', anchors: [], content: [{ type: 'text', text: paragraph }],
      })),
    })),
  };
  const id = await store.keep(document, { source, details });
  await store.reload();
  return id;
}
