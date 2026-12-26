'use strict';
(function(root){
  const ESC={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
  function escapeHtml(value){
    return String(value??'').replace(/[&<>"']/g,ch=>ESC[ch]);
  }
  function safeHref(value){
    const raw=String(value??'').trim().replace(/^<|>$/g,'');
    if(!raw||/[\s<>"'`]/.test(raw)) return;
    if(/^mailto:/i.test(raw)){
      try{
        return new URL(raw).protocol==='mailto:'?raw:undefined;
      }catch{return;}
    }
    if(!/^https?:\/\//i.test(raw)) return;
    try{
      const url=new URL(raw);
      if(url.protocol!=='http:'&&url.protocol!=='https:') return;
      if(url.username||url.password) return;
      return url.href;
    }catch{return;}
  }
  function languageClass(value){
    const lang=String(value??'').trim();
    return /^[\w+-]+$/.test(lang)?' class="language-'+lang+'"':'';
  }
  // The emphasis marks that the text before an address opened and has not closed.
  function openMarks(before){
    const count=pattern=>(before.match(pattern)||[]).length;
    return ['*','_','~'].filter(mark=>{
      const run='\\'+mark+'+';
      return count(new RegExp('(?:^|[\\s(*_~])'+run+'(?=[^\\s*_~]|$)','g'))>
        count(new RegExp('[^\\s(*_~]'+run+'(?=$|[^\\w*_~])','g'));
    }).join('');
  }
  function trimBareUrl(href,before){
    const marks=/[*_~][).,;:!?]*$/.test(href)?openMarks(before):'';
    const outside=new RegExp('[.,;:!?'+marks+']+$');
    let cleaned=String(href).replace(outside,'');
    while(cleaned.endsWith(')')){
      const open=(cleaned.match(/\(/g)||[]).length;
      const close=(cleaned.match(/\)/g)||[]).length;
      if(close>open) cleaned=cleaned.slice(0,-1).replace(outside,'');
      else break;
    }
    return cleaned;
  }
  // Finished parts wait as placeholders: \u0000, a letter, a number and \u0001. Text never holds those marks.
  // An escape such as \* waits as its character code, so nothing reads it as formatting.
  function restoreEscapes(value,show){
    return value.replace(/\u0000E(\d+)\u0001/g,(_,code)=>show(String.fromCharCode(Number(code))));
  }
  // Two spaces or a backslash at the end of a line ask for a line break. Any other line end is a space.
  // A break waits as the character code of a new line.
  function joinLines(lines){
    return lines.map((line,i)=>{
      const text=line.trim();
      if(i===lines.length-1) return text;
      if(line.endsWith('  ')) return text+' \u0000E10\u0001 ';
      return /(^|[^\\])(\\\\)*\\$/.test(line)?text.slice(0,-1)+' \u0000E10\u0001 ':text+' ';
    }).join('');
  }
  function extractCodes(value,codes){
    let out='',i=0;
    while(i<value.length){
      if(value[i]==='\\'&&/[!-/:-@[-`{-~]/.test(value[i+1]||'')){
        out+='\u0000E'+value.charCodeAt(i+1)+'\u0001';
        i+=2;
        continue;
      }
      if(value[i]==='`'){
        let n=0;
        while(value[i+n]==='`') n++;
        let j=i+n,found=-1;
        while(j<value.length){
          if(value[j]==='\n') break;
          if(value[j]==='`'){
            let m=0;
            while(value[j+m]==='`') m++;
            if(m===n){found=j;break;}
            j+=m;
            continue;
          }
          j++;
        }
        if(found>=0){
          let code=value.slice(i+n,found);
          if(code.startsWith(' ')&&code.endsWith(' ')&&/[^ ]/.test(code)) code=code.slice(1,-1);
          codes.push('<code>'+escapeHtml(code.replace(/ \u0000E10\u0001 /g,' '))+'</code>');
          out+='\u0000C'+(codes.length-1)+'\u0001';
          i=found+n;
          continue;
        }
        out+=value.slice(i,i+n);
        i+=n;
        continue;
      }
      out+=value[i++];
    }
    return out;
  }
  // Pairs each [ with its own ], so a label can hold brackets. A link inside a label wins over the outer one.
  function bracketEnds(value){
    const ends=new Map();
    let open=[];
    for(let i=0;i<value.length;i++){
      if(value[i]==='[') open.push(i);
      else if(value[i]===']'&&open.length){
        const start=open.pop();
        ends.set(start,i);
        if(value[i+1]==='('&&value[start-1]!=='!') open=[];
      }
    }
    return ends;
  }
  // Pairs each ( with its own ) on the same line.
  function parenEnds(value){
    const ends=new Map();
    let open=[];
    for(let i=0;i<value.length;i++){
      if(value[i]==='\n') open=[];
      else if(value[i]==='(') open.push(i);
      else if(value[i]===')'&&open.length) ends.set(open.pop(),i);
    }
    return ends;
  }
  function extractLinks(value,links){
    const ends=bracketEnds(value),parens=parenEnds(value);
    let out='',i=0;
    while(i<value.length){
      if(value[i]==='['){
        const close=ends.get(i);
        if(close>i&&value[close+1]==='('){
          const j=parens.get(close+1);
          if(j!==undefined){
            const label=value.slice(i+1,close);
            const href=restoreEscapes(value.slice(close+2,j),ch=>ch).replace(/\s+(?:"[^"]*"|'[^']*')\s*$/,'');
            const safe=safeHref(href);
            if(safe&&!label.includes('\n')){
              links.push({label,href:safe});
              out+='\u0000L'+(links.length-1)+'\u0001';
              i=j+1;
              continue;
            }
          }
        }
      }
      out+=value[i++];
    }
    return out;
  }
  // Bold text can hold italic text. Each finished part is set aside, so tags always close in order.
  const STRONG=/\*\*(?!\s|\*[^*\n]+\*{3})((?:[^*\n]|\*(?=\s)|\*(?!\s)[^*\n]*[^*\s]\*)+)(?<!\s)\*\*/g;
  const STRONG_LINE=/(?<![A-Za-z0-9_])__(?!\s)((?:[^_\n]|(?<=[A-Za-z0-9])_(?=[A-Za-z0-9])|(?<![A-Za-z0-9])_(?!\s)[^_\n]*[^_\s]_)+)(?<!\s)__(?![A-Za-z0-9_])/g;
  function renderEmphasis(value){
    const parts=[];
    const hold=tag=>(_,inner)=>{
      parts.push('<'+tag+'>'+mark(inner)+'</'+tag+'>');
      return '\u0000M'+(parts.length-1)+'\u0001';
    };
    const mark=text=>text.replace(/~~([^~\n]+)~~/g,hold('del'))
      .replace(STRONG,hold('strong')).replace(STRONG_LINE,hold('strong'))
      .replace(/(?<!\*)\*(?!\s)([^*\n]*[^*\s])\*(?!\*)/g,hold('em'))
      .replace(/(?<![A-Za-z0-9_])_(?!\s)([^_\n]*[^_\s])_(?![A-Za-z0-9_])/g,hold('em'));
    const restore=text=>text.replace(/\u0000M(\d+)\u0001/g,(all,n)=>parts[n]===undefined?'':restore(parts[n]));
    return restore(mark(value));
  }
  function renderInline(text,nested,sharedCodes){
    const codes=sharedCodes||[],links=[];
    let value=String(text??'');
    if(!sharedCodes) value=extractCodes(value,codes);
    if(!nested) value=extractLinks(value,links);
    if(!nested) value=value.replace(/(^|[\s(*_~])((?:https?:\/\/|mailto:)(?:[^\s<\u0000\u0001]|\u0000E\d+\u0001)+)/gi,(all,lead,href,at,whole)=>{
      const cleaned=trimBareUrl(href,whole.slice(0,at+lead.length));
      const safe=safeHref(restoreEscapes(cleaned,ch=>ch));
      if(!safe) return all;
      links.push({label:cleaned,href:safe,plain:true});
      return lead+'\u0000L'+(links.length-1)+'\u0001'+href.slice(cleaned.length);
    });
    value=escapeHtml(value);
    value=renderEmphasis(value);
    value=value.replace(/\u0000L(\d+)\u0001/g,(_,n)=>{
      const link=links[Number(n)];
      if(!link) return '';
      return '<a href="'+escapeHtml(link.href)+'" target="_blank" rel="noopener noreferrer">'+(link.plain?escapeHtml(link.label):renderInline(link.label,true,codes))+'</a>';
    });
    if(!sharedCodes) value=restoreEscapes(value.replace(/ ?\u0000E10\u0001 ?/g,'<br>'),escapeHtml).replace(/\u0000C(\d+)\u0001/g,(_,n)=>codes[Number(n)]);
    return value;
  }
  function splitRow(line){
    const cells=[];
    let current='';
    const text=line.replace(/^\s*\|/,'').replace(/\|\s*$/,'');
    for(let i=0;i<text.length;i++){
      if(text[i]==='\\'&&text[i+1]==='|'){current+='|';i++;continue;}
      if(text[i]==='|'){cells.push(current.trim());current='';continue;}
      current+=text[i];
    }
    cells.push(current.trim());
    return cells;
  }
  function isDivider(line){
    const cells=splitRow(line);
    return cells.length>0&&cells.every(cell=>/^:?-+:?$/.test(cell));
  }
  function isTableStart(lines,i){
    return i+1<lines.length&&lines[i].includes('|')&&isDivider(lines[i+1]);
  }
  function renderTable(lines,start){
    const header=splitRow(lines[start]);
    let i=start+2;
    const rows=[];
    while(i<lines.length&&lines[i].includes('|')&&!isBlockStart([lines[i]],0)) rows.push(splitRow(lines[i++]));
    const head='<thead><tr>'+header.map(cell=>'<th>'+renderInline(cell)+'</th>').join('')+'</tr></thead>';
    const body=rows.length?'<tbody>'+rows.map(row=>'<tr>'+header.map((_,n)=>'<td>'+renderInline(row[n]||'')+'</td>').join('')+'</tr>').join('')+'</tbody>':'';
    return {html:'<div class="table-wrap"><table>'+head+body+'</table></div>',next:i};
  }
  function listItem(line){
    const unordered=/^(\s*)([-*+])\s+(.*)$/.exec(line);
    if(unordered) return {indent:leadingIndent(line),ordered:false,text:unordered[3]};
    const ordered=/^(\s*)(\d+)\.\s+(.*)$/.exec(line);
    if(ordered) return {indent:leadingIndent(line),ordered:true,text:ordered[3],start:Number(ordered[2])};
  }
  function stripIndent(line,indent){
    let n=0;
    while(n<indent&&(line[n]===' '||line[n]==='\t')) n++;
    return line.slice(n);
  }
  function fenceOpen(line){
    const match=/^(\s*)(`{3,}(?!.*`)|~{3,})(.*)$/.exec(line);
    if(!match) return;
    return {indent:match[1].length,ticks:match[2],lang:match[3]};
  }
  function fenceClose(line,ticks,maxIndent){
    const match=/^(\s*)(`{3,}|~{3,})\s*$/.exec(line);
    if(!match||!match[2].startsWith(ticks)) return false;
    return match[1].length<=maxIndent;
  }
  function leadingIndent(line){
    return /^\s*/.exec(line)[0].replace(/\t/g,'    ').length;
  }
  function nextContentIndex(lines,i){
    let j=i;
    while(j<lines.length&&!lines[j].trim()) j++;
    return j;
  }
  function continuesList(lines,i,indent,ordered,floor){
    const n=nextContentIndex(lines,i);
    if(n>=lines.length) return false;
    const item=listItem(lines[n]);
    if(item) return item.indent>indent||(item.indent>=floor&&item.ordered===ordered);
    return leadingIndent(lines[n])>indent;
  }
  // Reads a code block from the line after its fence. The fence's own indentation is not part of the code.
  // Inside a list item, code without a closing fence ends at the first line indented no more than `itemIndent`.
  function readFence(lines,i,fence,maxIndent,itemIndent=-1){
    const body=[];
    let closed=false;
    while(i<lines.length&&!(closed=fenceClose(lines[i],fence.ticks,maxIndent))){
      if(lines[i].trim()&&leadingIndent(lines[i])<=itemIndent) break;
      body.push(stripIndent(lines[i++],fence.indent));
    }
    if(!closed&&itemIndent>=0) while(body.length&&!body[body.length-1].trim()){body.pop();i--;}
    return {html:'<pre><code'+languageClass(fence.lang)+'>'+escapeHtml(body.join('\n'))+'</code></pre>',next:closed?i+1:i};
  }
  // Reads the rest of a list item as blocks: paragraphs, headings, quotes, tables and code.
  // After a blank line, four more spaces than the item's text needs make code.
  function readItemBlocks(lines,i,indent,width,depth){
    const first=leadingIndent(lines[i]);
    const size=first>=width+4?width:first;
    const body=[];
    while(i<lines.length&&(!lines[i].trim()||leadingIndent(lines[i])>indent)) body.push(dropIndent(lines[i++],size));
    while(!body[body.length-1].trim()){body.pop();i--;}
    return {html:renderMarkdown(body.join('\n'),depth+1),next:i};
  }
  function dropIndent(line,size){
    const lead=/^\s*/.exec(line)[0];
    return lead.replace(/\t/g,'    ').slice(size)+line.slice(lead.length);
  }
  function renderList(lines,start,depth=0,floor=0){
    const first=listItem(lines[start]);
    const open=first.ordered?(first.start!==1?'<ol start="'+first.start+'">':'<ol>'):'<ul>';
    const close=first.ordered?'</ol>':'</ul>';
    const items=[];
    let i=start;
    // Where the current item's marker and text start. Markers left of `floor` belong to an outer list.
    let indent=first.indent;
    let textColumn=Infinity;
    while(i<lines.length){
      if(!lines[i].trim()){
        if(!continuesList(lines,i+1,indent,first.ordered,floor)) break;
        i=nextContentIndex(lines,i+1);
        continue;
      }
      const item=listItem(lines[i]);
      if(!item||item.indent<floor) break;
      // A marker of the same kind left of the item's text starts the next item, not a list inside this one.
      if(item.ordered!==first.ordered||item.indent>=textColumn){
        if(item.indent<=indent) break;
        const nested=renderList(lines,i,depth,Math.min(textColumn,item.indent));
        if(items.length) items[items.length-1]=items[items.length-1].replace(/<\/li>$/,'')+nested.html+'</li>';
        else items.push('<li>'+nested.html+'</li>');
        i=nested.next;
        continue;
      }
      const chunks=[];
      const parts=[item.text];
      const flushText=()=>{
        if(!parts.length) return;
        chunks.push(renderInline(joinLines(parts)));
        parts.length=0;
      };
      const width=lines[i].length-item.text.length;
      indent=item.indent;
      textColumn=indent+lines[i].trimStart().length-item.text.length;
      // Code can open right after the marker.
      const opened=fenceOpen(item.text);
      if(opened){
        const code=readFence(lines,i+1,{...opened,indent:width},Infinity,indent);
        parts.length=0;
        chunks.push(code.html);
        i=code.next;
      }else i++;
      while(i<lines.length){
        if(!lines[i].trim()){
          if(!continuesList(lines,i+1,indent,first.ordered,floor)) break;
          const n=nextContentIndex(lines,i+1);
          if(listItem(lines[n])&&leadingIndent(lines[n])<textColumn+4) break;
          i=n;
          if(depth<MAX_QUOTES&&!fenceOpen(lines[i])){
            flushText();
            const rest=readItemBlocks(lines,i,indent,textColumn,depth);
            chunks.push(rest.html);
            i=rest.next;
          }
          continue;
        }
        if(listItem(lines[i])) break;
        if(leadingIndent(lines[i])<=indent){
          // Text on the very next line still belongs to the item.
          if(!parts.length||isBlockStart(lines,i)) break;
          parts.push(lines[i++]);
          continue;
        }
        const fence=fenceOpen(lines[i]);
        if(fence){
          flushText();
          const code=readFence(lines,i+1,fence,Infinity,indent);
          chunks.push(code.html);
          i=code.next;
          continue;
        }
        const inner=lines.slice(i,i+2).map(line=>dropIndent(line,leadingIndent(lines[i])));
        if(depth<MAX_QUOTES&&isBlockStart(inner,0)){
          flushText();
          const rest=readItemBlocks(lines,i,indent,leadingIndent(lines[i]),depth);
          chunks.push(rest.html);
          i=rest.next;
          continue;
        }
        parts.push(lines[i]);
        i++;
      }
      flushText();
      items.push('<li>'+chunks.join('')+'</li>');
    }
    return {html:open+items.join('')+close,next:i};
  }
  function isBlockStart(lines,i){
    const line=lines[i];
    return !line.trim()||(fenceOpen(line)?.indent<=3)||/^ {0,3}#{1,6}\s+/.test(line)||/^ {0,3}>\s?/.test(line)
      ||!!listItem(line)||isTableStart(lines,i);
  }
  // Deeper quotes stay plain text, so a hostile reply cannot exhaust the stack.
  const MAX_QUOTES=12;
  function renderMarkdown(source,depth=0){
    const lines=String(source??'').replace(/[\u0000\u0001]/g,'').replace(/\r\n?/g,'\n').split('\n');
    const html=[];
    let i=0;
    while(i<lines.length){
      const line=lines[i];
      if(!line.trim()){i++;continue;}
      // Four spaces or a tab before text make it code, unless it continues a paragraph.
      if(leadingIndent(line)>=4&&!(lines[i-1]?.trim()&&html[html.length-1]?.startsWith('<p>'))){
        const body=[];
        while(i<lines.length&&(!lines[i].trim()||leadingIndent(lines[i])>=4)) body.push(dropIndent(lines[i++],4));
        while(!body[body.length-1].trim()){body.pop();i--;}
        html.push('<pre><code>'+escapeHtml(body.join('\n'))+'</code></pre>');
        continue;
      }
      const openFence=fenceOpen(line);
      // Up to three spaces before a block do not change what it is.
      if(openFence&&openFence.indent<=3){
        const code=readFence(lines,i+1,openFence,3);
        html.push(code.html);
        i=code.next;
        continue;
      }
      const heading=/^ {0,3}(#{1,6})\s+(.*)$/.exec(line);
      if(heading){
        const level=heading[1].length;
        html.push('<h'+level+'>'+renderInline(heading[2].replace(/\s+#+\s*$/,''))+'</h'+level+'>');
        i++;
        continue;
      }
      if(depth<MAX_QUOTES&&/^ {0,3}>\s?/.test(line)){
        const quoted=[];
        while(i<lines.length&&/^ {0,3}>\s?/.test(lines[i])) quoted.push(lines[i++].replace(/^ {0,3}>\s?/,''));
        html.push('<blockquote>'+renderMarkdown(quoted.join('\n'),depth+1)+'</blockquote>');
        continue;
      }
      if(isTableStart(lines,i)){
        const table=renderTable(lines,i);
        html.push(table.html);
        i=table.next;
        continue;
      }
      if(listItem(line)){
        const list=renderList(lines,i,depth);
        html.push(list.html);
        i=list.next;
        continue;
      }
      const para=[line];
      i++;
      while(i<lines.length&&!isBlockStart(lines,i)) para.push(lines[i++]);
      html.push('<p>'+renderInline(joinLines(para))+'</p>');
    }
    return html.join('');
  }
  function markdownView(source){
    const box=document.createElement('div');
    box.className='markdown';
    box.innerHTML=renderMarkdown(source);
    return box;
  }
  root.escapeHtml=escapeHtml;
  root.safeHref=safeHref;
  root.renderMarkdown=renderMarkdown;
  root.markdownView=markdownView;
  if(typeof module==='object'&&module.exports) module.exports={escapeHtml,safeHref,renderMarkdown,markdownView};
})(typeof globalThis!=='undefined'?globalThis:this);
