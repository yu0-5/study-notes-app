import type { BoardItem, LessonCue } from '../../../shared/lesson';

function equation(value:string) { return '$$\n' + value.replace(/^\$+|\$+$/g,'') + '\n$$'; }
function serialize(item:BoardItem) {
  switch (item.kind) {
    case 'note': return item.label;
    case 'highlight': return item.label + '\n\n> ' + item.quote;
    case 'formula': return item.label + '\n\n' + equation(item.latex);
    case 'derivation': return [item.label,...item.steps.map(s=>equation(s.latex)+'\n\n'+s.reason)].join('\n\n');
    case 'relations': {
      const label = (id:string)=>item.nodes.find(n=>n.id===id)?.label;
      return [item.label, ...item.edges.map(e=>'- '+label(e.from)+' → '+label(e.to))].join('\n');
    }
    case 'table': {
      const row = (cells:string[])=>'| '+cells.map(s=>s.replaceAll('|','\\|').replaceAll('\n',' ')).join(' | ')+' |';
      return item.label+'\n\n'+[row(item.headers),row(item.headers.map(()=>'---')),...item.rows.map(row)].join('\n');
    }
  }
}
export function lessonNote(cue:LessonCue) {
  return ['## '+cue.title,cue.narration,...cue.board.map(serialize),...cue.citations.map(({ evidence, quote }) => {
    const { title, page, pageOffset, documentId, text } = evidence;
    if (!page) return '出处　' + title + ' 第 ' + evidence.lineStart + ' 行';
    const offset = pageOffset === undefined ? -1 : pageOffset + text.indexOf(quote);
    const params = new URLSearchParams({ documentId, page: String(page), offset: String(offset), quote });
    return '出处　' + title + ' [第 ' + page + ' 页](#study-pdf?' + params + ')';
  })].join('\n\n');
}
