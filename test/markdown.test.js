'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {escapeHtml,safeHref,renderMarkdown}=require('../src/renderer/markdown');
const {safeExternalUrl}=require('../src/main');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');

test('Markdown renders headings, emphasis, lists, quotes, code and tables',()=>{
  const html=renderMarkdown([
    '# Title',
    '',
    'A **bold** and *italic* and ~~gone~~ word with `code`.',
    '',
    '- one',
    '- two',
    '',
    '1. first',
    '2. second',
    '',
    '> quoted **text**',
    '',
    '```js',
    'const n = 1 < 2;',
    '```',
    '',
    '| Name | Role |',
    '| --- | --- |',
    '| Ada | Owner |'
  ].join('\n'));
  assert.match(html,/<h1>Title<\/h1>/);
  assert.match(html,/<strong>bold<\/strong>/);
  assert.match(html,/<em>italic<\/em>/);
  assert.match(html,/<del>gone<\/del>/);
  assert.match(html,/<code>code<\/code>/);
  assert.match(html,/<ul><li>one<\/li><li>two<\/li><\/ul>/);
  assert.match(html,/<ol><li>first<\/li><li>second<\/li><\/ol>/);
  assert.match(html,/<blockquote><p>quoted <strong>text<\/strong><\/p><\/blockquote>/);
  assert.match(html,/<pre><code class="language-js">const n = 1 &lt; 2;<\/code><\/pre>/);
  assert.match(html,/<table>.*<th>Name<\/th>.*<td>Ada<\/td>.*<\/table>/);
});

test('safe links stay clickable and unsafe schemes never become anchors',()=>{
  const html=renderMarkdown([
    '[Docs](https://blasto.dev/help)',
    '[Mail](mailto:support@blasto.dev)',
    '[Bad](javascript:alert(1))',
    '[File](file:///etc/passwd)',
    'See https://example.com/path.'
  ].join('\n\n'));
  assert.match(html,/<a href="https:\/\/blasto.dev\/help" target="_blank" rel="noopener noreferrer">Docs<\/a>/);
  assert.match(html,/<a href="mailto:support@blasto.dev" target="_blank" rel="noopener noreferrer">Mail<\/a>/);
  assert.match(html,/<a href="https:\/\/example.com\/path" target="_blank" rel="noopener noreferrer">https:\/\/example.com\/path<\/a>\./);
  assert.doesNotMatch(html,/href="javascript:/i);
  assert.doesNotMatch(html,/href="file:/i);
  assert.match(html,/\[Bad\]\(javascript:alert\(1\)\)/);
  assert.match(html,/\[File\]\(file:\/\/\/etc\/passwd\)/);
  assert.equal(safeHref('https://blasto.dev'),'https://blasto.dev/');
  assert.equal(safeHref('http://example.com'),'http://example.com/');
  assert.equal(safeHref('mailto:support@blasto.dev'),'mailto:support@blasto.dev');
  assert.equal(safeHref('javascript:alert(1)'),undefined);
  assert.equal(safeHref('data:text/html,hi'),undefined);
  assert.equal(safeExternalUrl('https://blasto.dev/help'),'https://blasto.dev/help');
  assert.equal(safeExternalUrl('mailto:support@blasto.dev'),'mailto:support@blasto.dev');
  assert.equal(safeExternalUrl('javascript:alert(1)'),undefined);
  assert.equal(safeExternalUrl('file:///tmp'),undefined);
});

test('raw HTML is escaped before Markdown so scripts and handlers cannot run',()=>{
  const html=renderMarkdown([
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '**<b>nope</b>**',
    '[xss](https://example.com" onclick="alert(1))',
    '`'+'<img src=x onerror=alert(1)>'+'`',
    '',
    '```',
    '<script>alert(2)</script>',
    '```',
    '',
    '| Col |',
    '| --- |',
    '| <svg onload=alert(1)> |'
  ].join('\n'));
  assert.equal(escapeHtml('<b>"&\'</b>'),'&lt;b&gt;&quot;&amp;&#39;&lt;/b&gt;');
  assert.match(html,/&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html,/&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html,/<strong>&lt;b&gt;nope&lt;\/b&gt;<\/strong>/);
  assert.match(html,/<code>&lt;img src=x onerror=alert\(1\)&gt;<\/code>/);
  assert.match(html,/<pre><code>&lt;script&gt;alert\(2\)&lt;\/script&gt;<\/code><\/pre>/);
  assert.match(html,/<td>&lt;svg onload=alert\(1\)&gt;<\/td>/);
  assert.doesNotMatch(html,/<script/i);
  assert.doesNotMatch(html,/<img/i);
  assert.doesNotMatch(html,/<svg/i);
  assert.doesNotMatch(html,/<a /);
  assert.doesNotMatch(html,/<[^>]+onclick=/i);
  assert.doesNotMatch(html,/<[^>]+onerror=/i);
  assert.doesNotMatch(html,/<[^>]+onload=/i);
});

test('Markdown keeps code in link labels, balanced URL parentheses, escaped table pipes and snake_case names',()=>{
  const html=renderMarkdown([
    '[`Array.map`](https://example.com/docs)',
    '[Reference](https://en.wikipedia.org/wiki/Command_center_(disambiguation))',
    'See https://en.wikipedia.org/wiki/Command_center_(disambiguation).',
    'Use standard_id and bot_id to identify the record.',
    'This is _italic_ text.',
    '',
    '| Expr | Name |',
    '| --- | --- |',
    '| a \\| b | Union |'
  ].join('\n'));
  assert.match(html,/<a href="https:\/\/example.com\/docs" target="_blank" rel="noopener noreferrer"><code>Array.map<\/code><\/a>/);
  assert.match(html,/<a href="https:\/\/en.wikipedia.org\/wiki\/Command_center_\(disambiguation\)" target="_blank" rel="noopener noreferrer">Reference<\/a>/);
  assert.match(html,/<a href="https:\/\/en.wikipedia.org\/wiki\/Command_center_\(disambiguation\)" target="_blank" rel="noopener noreferrer">https:\/\/en.wikipedia.org\/wiki\/Command_center_\(disambiguation\)<\/a>\./);
  assert.match(html,/Use standard_id and bot_id to identify the record\./);
  assert.match(html,/This is <em>italic<\/em> text\./);
  assert.match(html,/<td>a \| b<\/td><td>Union<\/td>/);
});

test('Help, Chief of Staff replies and history use the shared Markdown view',()=>{
  const html=renderMarkdown(read('docs/en.md'));
  assert.match(html,/<h1>Command Center<\/h1>/);
  assert.doesNotMatch(html,/<pre>/);
  assert.match(renderMarkdown(read('docs/es.md')),/<h1>Command Center<\/h1>/);
  assert.match(read('src/renderer/index.html'),/markdown\.js/);
  assert.match(read('src/renderer/app.js'),/markdown\(settings\.help\)/);
  assert.doesNotMatch(read('src/renderer/app.js'),/node\('pre',settings\.help\)/);
  assert.match(read('src/renderer/panels.js'),/markdown\(reply\.text\)/);
  assert.match(read('src/renderer/panels.js'),/markdown\(x\.text\)/);
});

test('List continuation lines stay inside the current item',()=>{
  assert.equal(
    renderMarkdown('1. Prepare\n   Review the scope.\n2. Apply'),
    '<ol><li>Prepare Review the scope.</li><li>Apply</li></ol>'
  );
  assert.equal(
    renderMarkdown('- Prepare\n  Review the scope.\n- Apply'),
    '<ul><li>Prepare Review the scope.</li><li>Apply</li></ul>'
  );
  assert.equal(
    renderMarkdown('1. Prepare\n\n   Review the scope.\n2. Apply'),
    '<ol><li>Prepare<p>Review the scope.</p></li><li>Apply</li></ol>'
  );
});

test('List items keep fenced code blocks and ordered lists keep their starting number',()=>{
  assert.equal(
    renderMarkdown('1. Install\n   ```sh\n   npm ci\n   npm test\n   ```\n2. Apply'),
    '<ol><li>Install<pre><code class="language-sh">npm ci\nnpm test</code></pre></li><li>Apply</li></ol>'
  );
  assert.equal(
    renderMarkdown('3. Deploy the change\n4. Verify the result'),
    '<ol start="3"><li>Deploy the change</li><li>Verify the result</li></ol>'
  );
});

test('Very deep quotes stay text instead of failing',()=>{
  const html=renderMarkdown('> '.repeat(8000)+'end');
  assert.equal(html.match(/<blockquote>/g).length,12);
  assert.match(html,/end<\/p>/);
  assert.equal(renderMarkdown('> > inner'),'<blockquote><blockquote><p>inner</p></blockquote></blockquote>');
});

test('Emphasis around a bare address stays out of the link',()=>{
  const link='<a href="https://example.org/a" target="_blank" rel="noopener noreferrer">https://example.org/a</a>';
  for(const [mark,tag] of [['**','strong'],['__','strong'],['*','em'],['_','em'],['~~','del']])
    assert.equal(renderMarkdown(mark+'Visit https://example.org/a'+mark+', then'),'<p><'+tag+'>Visit '+link+'</'+tag+'>, then</p>');
});

test('A bare address keeps its own last character unless emphasis is open',()=>{
  for(const url of ['https://example.org/user_','https://example.org/~','https://example.org/a*'])
    assert.ok(renderMarkdown('See '+url+' now').includes('>'+url+'</a> now'),url);
  assert.ok(renderMarkdown('**Bold** then https://example.org/user_.').includes('>https://example.org/user_</a>.'));
  assert.ok(renderMarkdown('**Visit https://example.org/a**').startsWith('<p><strong>Visit <a '));
});

test('Longer fences and multi-backtick code spans keep their contents',()=>{
  assert.equal(
    renderMarkdown('````markdown\n```sh\nnpm test\n```\n````\nAfter'),
    '<pre><code class="language-markdown">```sh\nnpm test\n```</code></pre><p>After</p>'
  );
  assert.equal(
    renderMarkdown('1. Show\n   ````md\n   ```sh\n   npm test\n   ```\n   ````\n2. Apply'),
    '<ol><li>Show<pre><code class="language-md">```sh\nnpm test\n```</code></pre></li><li>Apply</li></ol>'
  );
  assert.equal(
    renderMarkdown('Use `` `literal` `` when writing Markdown.'),
    '<p>Use <code>`literal`</code> when writing Markdown.</p>'
  );
});

test('A bare address next to a Markdown link still renders',()=>{
  const html=renderMarkdown('Visit https://example.org/a[Docs](https://example.org/docs)');
  assert.match(html,/<a href="https:\/\/example.org\/a" target="_blank" rel="noopener noreferrer">https:\/\/example.org\/a<\/a>/);
  assert.match(html,/<a href="https:\/\/example.org\/docs" target="_blank" rel="noopener noreferrer">Docs<\/a>/);
});

test('Signs between spaces stay as typed',()=>{
  for(const text of ['x * y * z','2 ** 3 ** 4','a _ b _ c'])
    assert.equal(renderMarkdown(text),'<p>'+text+'</p>');
  assert.equal(renderMarkdown('*a* **b c** _d_'),'<p><em>a</em> <strong>b c</strong> <em>d</em></p>');
});

test('Link labels can hold brackets',()=>{
  assert.equal(renderMarkdown('[Read [v2] docs](https://e.test/)'),'<p>'+'<a href="https://e.test/" target="_blank" rel="noopener noreferrer">Read [v2] docs</a></p>');
  assert.equal(renderMarkdown('[a [b](https://e.test/)'),'<p>[a '+'<a href="https://e.test/" target="_blank" rel="noopener noreferrer">b</a></p>');
})

test('A new block ends a table',()=>{
  const table='Name | Value\n--- | ---\na | b\n'
  const html='<div class="table-wrap"><table><thead><tr><th>Name</th><th>Value</th></tr></thead><tbody><tr><td>a</td><td>b</td></tr></tbody></table></div>'
  assert.equal(renderMarkdown(table+'## Yes | No'),html+'<h2>Yes | No</h2>');
  assert.equal(renderMarkdown(table+'> q | r'),html+'<blockquote><p>q | r</p></blockquote>');
  assert.equal(renderMarkdown(table+'- x | y'),html+'<ul><li>x | y</li></ul>');
})

test('Bold text can hold italic text and tags close in order',()=>{
  const cases={
    '**Important: use *only* staging.**':'<strong>Important: use <em>only</em> staging.</strong>',
    '__a _b_ c__':'<strong>a <em>b</em> c</strong>',
    '**use *only***':'<strong>use <em>only</em></strong>',
    '***both***':'<em><strong>both</strong></em>',
    '**5 * 3 = 15**':'<strong>5 * 3 = 15</strong>',
    '__snake_case__':'<strong>snake_case</strong>',
    '*a **b* c**':'*a <strong>b* c</strong>',
    '~~a *b~~ c*':'<del>a *b</del> c*'
  };
  for(const [text,html] of Object.entries(cases)) assert.equal(renderMarkdown(text),'<p>'+html+'</p>');
});

test('Links can have a title, and a bold address is still a link',()=>{
  const link=label=>'<a href="https://e.test/" target="_blank" rel="noopener noreferrer">'+label+'</a>';
  assert.equal(renderMarkdown('[a](https://e.test/ "Title")'),'<p>'+link('a')+'</p>');
  assert.equal(renderMarkdown('**https://e.test/**'),'<p><strong>'+link('https://e.test/')+'</strong></p>');
});

test('A table divider can have single dashes',()=>{
  assert.match(renderMarkdown('|a|b|\n|-|-|\n|1|2|'),/<th>a<\/th><th>b<\/th>.*<td>1<\/td><td>2<\/td>/);
});

test('Strong emphasis can contain italic text',()=>{
  assert.equal(renderMarkdown('**Important: use *only* staging.**'),'<p><strong>Important: use <em>only</em> staging.</strong></p>');
  assert.equal(renderMarkdown('__Important: use _only_ staging.__'),'<p><strong>Important: use <em>only</em> staging.</strong></p>');
  assert.equal(renderMarkdown('*Important: use **only** staging.*'),'<p><em>Important: use <strong>only</strong> staging.</em></p>');
  assert.equal(renderMarkdown('***bold italic***'),'<p><em><strong>bold italic</strong></em></p>');
});

test('A link never holds another link',()=>{
  const html=renderMarkdown('[![Build](https://e.test/b.png)](https://e.test/docs)');
  assert.equal(html,'<p><a href="https://e.test/docs" target="_blank" rel="noopener noreferrer">![Build](https://e.test/b.png)</a></p>');
  assert.equal(renderMarkdown('(*https://e.test/x*).'),'<p>(<em><a href="https://e.test/x" target="_blank" rel="noopener noreferrer">https://e.test/x</a></em>).</p>');
});

test('Blocks can be indented by up to three spaces',()=>{
  assert.equal(renderMarkdown('  ```sh\n  npm ci\n    npm test\n  ```\nThen'),'<pre><code class="language-sh">npm ci\n  npm test</code></pre><p>Then</p>')
  assert.equal(renderMarkdown('text\n   ## Next'),'<p>text</p><h2>Next</h2>')
  assert.equal(renderMarkdown('  > a\n > b'),'<blockquote><p>a b</p></blockquote>')
})

test('A bare address is shown exactly as typed',()=>{
  for(const url of ['https://e.test/api/__name__','https://e.test/*a*/b','https://e.test/~~x~~/y'])
    assert.equal(renderMarkdown(url),'<p><a href="'+url+'" target="_blank" rel="noopener noreferrer">'+url+'</a></p>');
});

test('Tilde fences hold code, and only a matching fence closes them',()=>{
  assert.equal(renderMarkdown('text\n~~~sh\necho first\n```\necho second\n~~~\nThen'),'<p>text</p><pre><code class="language-sh">echo first\n```\necho second</code></pre><p>Then</p>')
  assert.equal(renderMarkdown('- a\n  ~~~~\n  ~~~\n  ~~~~\n- b'),'<ul><li>a<pre><code>~~~</code></pre></li><li>b</li></ul>')
  assert.equal(renderMarkdown('~~old~~ new'),'<p><del>old</del> new</p>')
})

test('A backslash keeps punctuation as plain text',()=>{
  const cases={
    'Use \\*prod\\* now':'Use *prod* now',
    'a\\_b\\_c':'a_b_c',
    '\\[a](b)':'[a](b)',
    '\\`a\\`':'`a`',
    '`a\\`b':'<code>a\\</code>b',
    '\\<b\\>':'&lt;b&gt;',
    '**a\\*b**':'<strong>a*b</strong>',
    'C:\\Users':'C:\\Users'
  }
  for(const [text,html] of Object.entries(cases)) assert.equal(renderMarkdown(text),'<p>'+html+'</p>')
  assert.match(renderMarkdown('[a](https://e.test/x\\_y)'),/href="https:\/\/e\.test\/x_y"/)
})

test('Text next to code never reads as a placeholder',()=>{
  for(const text of ['L1','C1','M0','E42','7'])
    assert.equal(renderMarkdown('`a`'+text+'`b`'),'<p><code>a</code>'+text+'<code>b</code></p>')
  assert.equal(renderMarkdown('x\u0000E60\u0001y'),'<p>xE60y</p>')
})

test('Tilde fences keep code lines',()=>{
  assert.equal(
    renderMarkdown('~~~sh\nnpm ci\nnpm test\n~~~\nAfter'),
    '<pre><code class="language-sh">npm ci\nnpm test</code></pre><p>After</p>'
  );
  assert.equal(
    renderMarkdown('~~~~md\n~~~\nnpm test\n~~~\n~~~~'),
    '<pre><code class="language-md">~~~\nnpm test\n~~~</code></pre>'
  );
});

test('Backslash escapes keep Markdown punctuation literal',()=>{
  assert.equal(renderMarkdown('Use \\*prod\\* as the literal glob.'),'<p>Use *prod* as the literal glob.</p>');
  assert.equal(renderMarkdown('See \\[Docs](guide)'),'<p>See [Docs](guide)</p>');
  assert.doesNotMatch(renderMarkdown('See \\[Docs](https://example.com)'),/>Docs<\/a>/);
  assert.equal(renderMarkdown('A \\\\ slash'),'<p>A \\ slash</p>');
  assert.equal(renderMarkdown('\\`code\\`'),'<p>`code`</p>');
  assert.equal(renderMarkdown('`\\*prod\\*`'),'<p><code>\\*prod\\*</code></p>');
});

test('Code can open right after a list marker',()=>{
  assert.equal(renderMarkdown('- ```sh\n  echo first\n  ```\n- Next'),'<ul><li><pre><code class="language-sh">echo first</code></pre></li><li>Next</li></ul>')
  assert.equal(renderMarkdown('1. ~~~\n   x\n\n     y\n   ~~~\n   more\n2. Next'),'<ol><li><pre><code>x\n\n  y</code></pre>more</li><li>Next</li></ol>')
})

test('Three backticks closed on the same line are a code span',()=>{
  assert.equal(renderMarkdown('```ls``` lists\nmore'),'<p><code>ls</code> lists more</p>')
  assert.equal(renderMarkdown('- a\n  ```ls``` b\n- c'),'<ul><li>a <code>ls</code> b</li><li>c</li></ul>')
})

test('Two spaces or a backslash at the end of a line break it',()=>{
  assert.equal(renderMarkdown('One  \nTwo\\\nThree\nfour  '),'<p>One<br>Two<br>Three four</p>')
  assert.equal(renderMarkdown('- a  \n  b\n- **c  \n  d**'),'<ul><li>a<br>b</li><li><strong>c<br>d</strong></li></ul>')
  assert.equal(renderMarkdown('`a  \nb` c\\\\\nd'),'<p><code>a b</code> c\\ d</p>')
})

test('Code left open in a list item ends with the item',()=>{
  assert.equal(renderMarkdown('- Run:\n  ```\n  echo one\n- Verify'),'<ul><li>Run:<pre><code>echo one</code></pre></li><li>Verify</li></ul>')
  assert.equal(renderMarkdown('- ```\n  a\n\n  b\n\n# Next'),'<ul><li><pre><code>a\n\nb</code></pre></li></ul><h1>Next</h1>')
  assert.equal(renderMarkdown('- a\n  - b\n    ```\n    x\n  - c\n- d'),'<ul><li>a<ul><li>b<pre><code>x</code></pre></li><li>c</li></ul></li><li>d</li></ul>')
})

test('Marks inside a link do not close emphasis around it',()=>{
  assert.match(renderMarkdown('_Get [build](https://e.test/release_) here_'),/^<p><em>Get <a href="https:\/\/e\.test\/release_"[^>]*>build<\/a> here<\/em><\/p>$/)
})

test('Indented code keeps its lines',()=>{
  assert.equal(renderMarkdown('Run:\n\n    npm ci\n      npm test\n\n    x\n\nThen'),'<p>Run:</p><pre><code>npm ci\n  npm test\n\nx</code></pre><p>Then</p>')
  assert.equal(renderMarkdown('# H\n\ta <b>\n\tc'),'<h1>H</h1><pre><code>a &lt;b&gt;\nc</code></pre>')
  assert.equal(renderMarkdown('- a\n\n      npm ci\n      npm test\n- b'),'<ul><li>a<pre><code>npm ci\nnpm test</code></pre></li><li>b</li></ul>')
  assert.equal(renderMarkdown('text\n    more'),'<p>text more</p>')
})

test('A list item can hold paragraphs, headings, quotes and tables',()=>{
  assert.equal(renderMarkdown('1. a\n\n   more\n\n   again\n2. b'),'<ol><li>a<p>more</p><p>again</p></li><li>b</li></ol>')
  assert.equal(renderMarkdown('- a\n  ## H\n- b\n\n  > q\n- c'),'<ul><li>a<h2>H</h2></li><li>b<blockquote><p>q</p></blockquote></li><li>c</li></ul>')
  assert.match(renderMarkdown('- x\n\n  | a |\n  |---|\n  | 1 |\n- y'),/^<ul><li>x.*<th>a<\/th>.*<td>1<\/td>.*<\/li><li>y<\/li><\/ul>$/)
})

test('Text on the line after a list item belongs to it',()=>{
  assert.equal(renderMarkdown('- a\nb\n- c\n\nd'),'<ul><li>a b</li><li>c</li></ul><p>d</p>')
  assert.equal(renderMarkdown('  1. a\n  b'),'<ol><li>a b</li></ol>')
  assert.equal(renderMarkdown('- a\n# H'),'<ul><li>a</li></ul><h1>H</h1>')
})

test('Four-space indented code keeps its lines',()=>{
  assert.equal(renderMarkdown('Run:\n\n    npm ci\n    npm test'),'<p>Run:</p><pre><code>npm ci\nnpm test</code></pre>')
  assert.equal(renderMarkdown('    a\n      b\n\n    c\nDone'),'<pre><code>a\n  b\n\nc</code></pre><p>Done</p>')
  assert.equal(renderMarkdown('text\n    still text'),'<p>text still text</p>')
  assert.equal(renderMarkdown('- Run:\n\n      npm ci\n      npm test\n- Next'),'<ul><li>Run:<pre><code>npm ci\nnpm test</code></pre></li><li>Next</li></ul>')
  assert.equal(renderMarkdown('    <script>alert(1)</script>'),'<pre><code>&lt;script&gt;alert(1)&lt;/script&gt;</code></pre>')
})

test('Indented lines that look like a list are code after a blank line',()=>{
  assert.equal(renderMarkdown('    - first\n    - second'),'<pre><code>- first\n- second</code></pre>')
  assert.equal(renderMarkdown('- a\n\n      1. x\n- b'),'<ul><li>a<pre><code>1. x</code></pre></li><li>b</li></ul>')
  assert.equal(renderMarkdown('Steps:\n    - a\n    - b'),'<p>Steps:</p><ul><li>a</li><li>b</li></ul>')
  assert.equal(renderMarkdown('- a\n\n    - b\n\n        - c'),'<ul><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li></ul>')
})

test('A slightly indented marker starts the next item',()=>{
  assert.equal(renderMarkdown('1. First\n 1. Second\n1. Third'),'<ol><li>First</li><li>Second</li><li>Third</li></ol>')
  assert.equal(renderMarkdown('  - a\n - b\n\n- c'),'<ul><li>a</li><li>b</li><li>c</li></ul>')
  assert.equal(renderMarkdown('1. a\n   - x\n  2. b\n3. c'),'<ol><li>a<ul><li>x</li></ul></li><li>b</li><li>c</li></ol>')
  assert.equal(renderMarkdown('1. a\n  - b\n2. c'),'<ol><li>a<ul><li>b</li></ul></li><li>c</li></ol>')
  assert.equal(renderMarkdown('- a\n\t- b\n- c'),'<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>')
})
