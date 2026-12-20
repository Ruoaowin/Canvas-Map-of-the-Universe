// One scanner for speculative display and the completed assistant decision.
// Only parseTextToolReply's completed result may be passed to the dispatcher.
const named = { quot:'"', apos:"'", amp:'&', lt:'<', gt:'>', lbrace:'{', rbrace:'}', lcub:'{', rcub:'}', lbrack:'[', rbrack:']', lsqb:'[', rsqb:']', colon:':', comma:',', bsol:'\\', num:'#' };
const entityTail = /(?:[a-z][a-z\d]{0,15}|#\d{1,7}|#x[\da-f]{1,6});/iy;
const partialTail = /^(?:[a-z][a-z\d]{0,15}|#(?:\d{0,7}|x[\da-f]{0,6}))?$/i;
const jsonSpace = /^[\t\r\n ]*$/;
const isLineEnd = c => c==='\r' || c==='\n';
const pairs = new Map([['"','"'],["'","'"],['“','”'],['‘','’'],['«','»'],['「','」'],['『','』']]);
const toolHead='"walangx"';

function entityAt(text, start, final) {
  entityTail.lastIndex=start;
  const match=entityTail.exec(text)?.[0];
  if (!match) {
    return !final && text.length-start<=16 && partialTail.test(text.slice(start)) ? null : false;
  }
  const key=match.slice(0,-1).toLowerCase();
  if (key[0]!=='#') return Object.hasOwn(named,key) ? [named[key],entityTail.lastIndex] : false;
  const hex=key[1]==='x';
  const value=Number.parseInt(key.slice(hex?2:1),hex?16:10);
  return value>0 && value<=0x10ffff ? [String.fromCodePoint(value),entityTail.lastIndex] : false;
}

function unit(text, start, final, layers=1) {
  if (start===text.length) return null;
  let c=text[start], end=start+1, layer=0;
  while(c==='&' && layer<layers) {
    const next=entityAt(text,end,final);
    if (next===null) return null;
    if (!next) break;
    [c,end]=next;
    layer++;
  }
  return {c,end,layer,raw:text.slice(start,end)};
}

function codeTag(text, first, final) {
  let i=first.end, name='', closing=false, inName=true;
  if (text[i]==='/') { closing=true; i++; }
  while(i<text.length) {
    const token=unit(text,i,final);
    if (!token) return undefined;
    i=token.end;
    const c=token.c.toLowerCase();
    if(c==='>') return ['code','pre'].includes(name) ? {end:i,name,closing} : null;
    if(c==='<' || isLineEnd(c)) return null;
    if(inName && !jsonSpace.test(c)) {
      name+=c;
      if(!['code','pre'].some(tag=>tag.startsWith(name))) return null;
    } else if(inName) {
      if(!['code','pre'].includes(name)) return null;
      inName=false;
    } else if(closing && !jsonSpace.test(c)) return null;
  }
  return final ? null : undefined;
}

function envelope(decoded) {
  if(!/^\{[\t\r\n ]*"walangx"[\t\r\n ]*:/.test(decoded)) return null;
  let parsed;
  try { parsed=JSON.parse(decoded); } catch { return null; }
  if(parsed.walangx!==1 || Object.keys(parsed).length!==2 || !Array.isArray(parsed.calls) || !parsed.calls.length ||
      !parsed.calls.every(c=>c && Object.keys(c).length===2 && typeof c.name==='string' && c.args && typeof c.args==='object' && !Array.isArray(c.args))) return null;
  return parsed.calls;
}

export function createTextToolScanner() {
  let pending='', lineLead=0, bare=true, prior='', bracket=0, escapedNext=false;
  let mode=null, obj=null, fence=null;
  const seenCalls=[];

  function scan(value, final) {
    const combined=pending+value;
    // A provider may split a Unicode scalar across JSON deltas as well as bytes.
    const high=!final && /[\ud800-\udbff]$/.test(combined) ? combined.slice(-1) : '';
    const text=high ? combined.slice(0,-1) : combined;
    pending='';
    const visible=[];
    let at=0;
    const paint=raw=>{
      if(raw) visible.push(raw);
    };
    // Update only the syntax context. Opaque text can safely be emitted while streaming.
    function advance(raw) {
      if(raw.trim()) bare=false;
      const lastLine=Math.max(raw.lastIndexOf('\n'),raw.lastIndexOf('\r'));
      if(lastLine!==-1) lineLead=/^ *$/.test(raw.slice(lastLine+1)) ? raw.length-lastLine-1 : -1;
      else if(lineLead>=0) lineLead=/^ *$/.test(raw) ? lineLead+raw.length : -1;
      prior=raw.at(-1) || prior;
    }
    const literal=raw=>{paint(raw);advance(raw);};
    const keep=calls=>{
      // The dispatcher rejects >4; keep an overflow sentinel without truncating to a runnable prefix.
      seenCalls.push(...calls.slice(0,Math.max(0,5-seenCalls.length)));
    };
    const objRaw=()=>obj.raw.join('');
    function finishObject() {
      const calls=!obj.inert && !obj.plain && envelope(obj.decoded.join(''));
      if(!calls) { paint(objRaw()); obj=null; return; }
      if(obj.escaped) { keep(calls); obj=null; return; }
      if(obj.standalone) { obj.calls=calls; return; }
      paint(objRaw()); obj=null;
    }

    while(at<text.length) {
      if(obj?.calls) {
        // Raw JSON still requires a complete standalone reply, not an inline example.
        const c=text[at];
        if(c.trim()) {
          paint(objRaw());
          obj=null;
        } else {
          at++;
          obj.raw.push(c);
          advance(c);
        }
        continue;
      }
      if(obj) {
        const token=unit(text,at,final,obj.head || obj.inert || (obj.escaped && !obj.string) ? 3 : obj.escaped ? 1 : 0);
        if(!token) break;
        const {c,raw,layer,end}=token;
        const quotedBefore=obj.string;
        if (layer>1) obj.inert=true;
        if(obj.head && !jsonSpace.test(c)) {
          obj.head=false;
          obj.escaped ||= layer>0;
          obj.key=c==='"' ? 0 : undefined;
          if(c!=='"' && c!=='}') {
            // Unknown/multi-layer escapes are kept inert and undecided until
            // the delimiter closes; don't open a new scope inside one.
            if(c==='&' || obj.inert) obj.inert=true;
            else obj.plain=true;
          }
        }
        if(quotedBefore && obj.key!==undefined && obj.key>=0) {
          if(c!==toolHead[++obj.key]) {
            if(!obj.inert) obj.plain=true;
            obj.key=-1;
          } else if(obj.key===toolHead.length-1) obj.key=-1;
        }
        at=end;
        if(obj.plain) {
          // Proven non-protocol text can flow immediately, but an object still
          // owns its scope: do not reinterpret nested examples as calls.
          if(obj.raw.length) { paint(objRaw()); obj.raw=[]; obj.decoded=[]; }
          paint(raw);
        } else {
          obj.raw.push(raw);
          obj.decoded.push(c);
        }
        advance(raw);
        if(obj.string) {
          if(obj.slash) obj.slash=false;
          else if(c==='\\') obj.slash=true;
          else if(c==='"') obj.string=false;
        } else if(c==='"') obj.string=true;
        else if(c==='{') obj.depth++;
        else if(c==='}' && --obj.depth===0) finishObject();
        continue;
      }

      if(fence) {
        let end=at;
        while(end<text.length && !isLineEnd(text[end])) end++;
        if(!fence.opening) {
          for(let i=at;i<end && !fence.bad;i++) {
            const c=text[i];
            if(c===fence.char && !fence.trailing) fence.run++;
            else if(!fence.run && c===' ' && ++fence.indent<=3) { /* closing fence indent */ }
            else if(fence.run && (c===' ' || c==='\t')) fence.trailing=true;
            else fence.bad=true;
          }
        }
        if(end===text.length) { literal(text.slice(at,end)); at=end; continue; }
        if(!fence.opening && !fence.bad && fence.run>=fence.count) fence=null;
        else Object.assign(fence,{opening:false,indent:0,run:0,trailing:false,bad:false});
        literal(text.slice(at,end+1)); at=end+1;
        continue;
      }
      if(mode?.line) {
        let end=at;
        while(end<text.length && !isLineEnd(text[end])) end++;
        if(end<text.length) { mode=null; end++; }
        literal(text.slice(at,end)); at=end;
        continue;
      }
      if(escapedNext) {
        const escaped=unit(text,at,final,3);
        if(!escaped) break;
        escapedNext=false;
        literal(escaped.raw); at=escaped.end;
        continue;
      }
      if(text[at]==='`' || (text[at]==='~' && !mode && lineLead>=0 && lineLead<4)) {
        const char=text[at];
        let end=at+1;
        while(text[end]===char) end++;
        if(end===text.length && !final) break;
        const count=end-at;
        if(mode?.ticks===count && char==='`') mode=null;
        else if(!mode && count>=3 && lineLead>=0 && lineLead<4) fence={char,count,opening:true};
        else if(!mode && char==='`') mode={ticks:count};
        literal(text.slice(at,end)); at=end;
        continue;
      }
      if(mode?.ticks) { literal(text[at++]); continue; }
      const token=unit(text,at,final,3);
      if(!token) break;
      const {c,raw,layer,end}=token;
      if(!mode && ((lineLead>=0 && lineLead<4 && c==='>') || lineLead>=4 || (lineLead>=0 && c==='\t'))) mode={line:true};
      if(mode?.line) { literal(raw); at=end; if(isLineEnd(c)) mode=null; continue; }
      if(c==='<' && (!mode || mode.tag)) {
        const tag=codeTag(text,token,final);
        if(tag===undefined) break;
        if(tag) {
          if(!tag.closing && !mode) mode={tag:tag.name};
          else if(tag.closing && mode?.tag===tag.name) mode=null;
          literal(text.slice(at,tag.end)); at=tag.end;
          continue;
        }
      }
      if(mode?.tag) { literal(raw); at=end; continue; }
      if(c==='\\') { escapedNext=true; literal(raw); at=end; continue; }
      if(mode?.quote) {
        if(c===mode.quote) mode=null;
        literal(raw); at=end; continue;
      }
      if(pairs.has(c) && (!(c==="'" || c==='‘') || !/\w/.test(prior))) mode={quote:pairs.get(c)};
      if(c==='[') bracket++;
      if(c===']') bracket=Math.max(0,bracket-1);
      if(c==='{' && !mode && !bracket) {
        obj={raw:[raw],decoded:['{'],head:true,depth:1,escaped:layer>0,inert:layer>1,standalone:bare};
        advance(raw); at=end;
        continue;
      }
      literal(raw); at=end;
    }
    pending=text.slice(at)+high;
    if(final && obj) {
      if(obj.calls) keep(obj.calls);
      else paint(objRaw());
      obj=null;
    }
    return visible.join('');
  }
  return {push:value=>scan(value,false), finish:()=>({content:scan('',true),calls:seenCalls})};
}

export function parseTextToolReply(text) {
  const scanner=createTextToolScanner();
  const prefix=scanner.push(text);
  const {content,calls}=scanner.finish();
  return {content:prefix+content,calls};
}
