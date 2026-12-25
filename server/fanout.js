export const fanout = {
  scenarios: { push: 'Fanout on write', pull: 'Fanout on read' },
  ddl: `CREATE TABLE followers (
    shop text, reader text, PRIMARY KEY (shop, reader)
  );
  CREATE TABLE posts (
    id integer PRIMARY KEY, shop text, body text
  );
  CREATE TABLE feed (
    reader text, post_id integer REFERENCES posts(id),
    PRIMARY KEY (reader, post_id)
  );
  CREATE TABLE views (
    reader text, post_id integer REFERENCES posts(id), body text
  );`,
  plan(mode) {
    const push = mode === 'push'
    const read = push
      ? `SELECT f.reader, p.id, p.body
FROM feed f JOIN posts p ON p.id = f.post_id
WHERE f.reader = $1`
      : `SELECT f.reader, p.id, p.body
FROM followers f JOIN posts p ON p.shop = f.shop
WHERE f.reader = $1`
    return [
      {
        title: 'Eight shoppers follow the store',
        detail:
          'Maya and seven others want updates when a shoe comes back in stock. Only Maya and Leo will check their feeds today. When should the service find the posts that belong in each feed?',
        active: [1],
        async execute(s) {
          await s.query(
            'Store',
            `INSERT INTO followers (shop, reader)
SELECT 'Stride', unnest($1::text[]) RETURNING *;`,
            [['Maya', 'Leo', 'Ava', 'Omar', 'Jo', 'Zoe', 'Sam', 'Nia']],
          )
        },
      },
      {
        title: 'Stride publishes post #42',
        detail:
          'The store saves “Blue runners back in stock” once. The post has an ID that every feed can reference, so a spelling correction only changes one copy of the text.',
        preview: 'How many copies of the post text do eight readers need?',
        active: [0, 1],
        async execute(s) {
          s.time = 1
          await s.query(
            'Store',
            `INSERT INTO posts (id, shop, body)
VALUES (42, 'Stride', 'Blue runners back in stock') RETURNING *;`,
          )
        },
      },
      {
        title: push ? 'Write a pointer into every feed' : 'Leave the feeds empty',
        detail: push
          ? 'One INSERT selects all eight followers and writes eight rows. Each row pairs a reader with post #42. The unique key makes replaying the delivery safe.'
          : 'Post #42 stays in the store’s list of posts. No one has opened the app, so the service skips building individual feeds. Check Feed to confirm it has zero rows.',
        preview: 'Before anyone opens the app, how many feed rows will exist?',
        active: [1],
        async execute(s) {
          s.time = 2
          if (push)
            await s.query(
              'Fanout worker',
              `INSERT INTO feed (reader, post_id)
SELECT f.reader, p.id FROM followers f
JOIN posts p ON p.shop = f.shop WHERE p.id = $1
ON CONFLICT DO NOTHING RETURNING *;`,
              [42],
            )
          else await s.query('Inspector', 'SELECT count(*) AS feed_rows FROM feed;')
        },
      },
      ...['Maya', 'Leo'].map((reader, i) => ({
        title: reader + ' opens the app',
        detail: push
          ? `The service looks up ${reader}’s prepared feed and fetches the post text by ID. It never needs to check who ${reader} follows.`
          : `The service looks up who ${reader} follows, then joins those accounts to their posts. It finds #42. For a reader following many accounts, this step may need to merge and sort many post lists.`,
        preview: i
          ? 'Leo opens the app too. How many prepared feeds went unused?'
          : 'How does the service find post #42 for Maya?',
        takeaway: i
          ? push
            ? 'Six feed rows went unread. Preparing feeds moves work to publication, which can cause a large backlog when a popular account posts.'
            : 'Two readers saw the same post with zero feed writes. Each refresh has more work. A hybrid can prepare ordinary feeds and merge popular accounts at read time.'
          : undefined,
        active: [1, 2],
        async execute(s) {
          s.time = 3 + i
          await s.query(
            'Feed API',
            `INSERT INTO views (reader, post_id, body)
${read}
ORDER BY p.id DESC LIMIT 10 RETURNING *;`,
            [reader],
          )
        },
      })),
    ]
  },
  async snapshot(s) {
    const feed = await s.read('SELECT * FROM feed ORDER BY reader')
    const views = await s.read('SELECT * FROM views ORDER BY reader')
    const posts = await s.read('SELECT * FROM posts')
    return {
      tables: {
        Feed: feed,
        Posts: posts,
        Followers: await s.read('SELECT * FROM followers ORDER BY reader'),
        Views: views,
      },
      stats: [
        posts.length ? 'Post #42' : '8 followers',
        feed.length + ' feed rows',
        views.length + ' of 8 opened',
      ],
    }
  },
}
