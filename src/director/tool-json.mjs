// 仅恢复明确的 JSON 分隔符错误；不补值、括号、引号，不求值表达式。
export function parseToolJson(raw,{onRepair=()=>{}}={}){
  try{return JSON.parse(raw);}catch{}
  let offset=0,repairs=0;
  const fail=reason=>{const error=new Error(`AI 编辑内容的 JSON 格式无效：${reason}（字符 ${offset}）`);error.code='DIRECTOR_TOOL_JSON';error.position=offset;error.context=raw.slice(Math.max(0,offset-100),offset+100);throw error;};
  const skip=()=>{const before=offset;while(/\s/.test(raw[offset]||'')&&offset<raw.length)offset++;return offset>before;};
  const repair=()=>{if(++repairs>8)fail('分隔符缺失过多，请拆成单个编辑操作');};
  function string(){
    const start=offset++;let escaped=false;
    while(offset<raw.length){const char=raw[offset++];if(escaped){escaped=false;continue;}if(char==='\\'){escaped=true;continue;}if(char==='"'){try{return JSON.parse(raw.slice(start,offset));}catch{fail('字符串转义不完整');}}}
    fail('字符串未闭合');
  }
  function value(depth=0){
    if(depth>40)fail('内容嵌套过深');skip();const char=raw[offset];
    if(char==='"')return string();
    if(char==='{'||char==='['){
      const object=char==='{',close=object?'}':']',result=object?{}:[];offset++;skip();if(raw[offset]===close){offset++;return result;}
      while(offset<raw.length){
        if(object){
          if(raw[offset]!=='"')fail('对象字段名必须使用双引号');const key=string();skip();if(raw[offset++]!==':')fail('字段名后缺少冒号');
          const child=value(depth+1);if(Object.hasOwn(result,key))fail('重复字段无法确定含义');Object.defineProperty(result,key,{value:child,writable:true,enumerable:true,configurable:true});
        }else result.push(value(depth+1));
        const whitespace=skip();
        if(raw[offset]===close){offset++;return result;}
        if(raw[offset]===','){offset++;skip();if(raw[offset]===close){repair();offset++;return result;}continue;}
        // 容器之间或有空白分隔的完整值之间，逗号是唯一缺失的 JSON 分隔符。
        if(object&&raw[offset]==='"'){repair();continue;}
        if(!object&&(/^[\[{"]$/.test(raw[offset]||'')||/^[\-0-9tfn]$/.test(raw[offset]||''))&&(whitespace||(/^[\[{]$/.test(raw[offset]||'')&&/^[}\]]$/.test(raw[offset-1]||'')))){repair();continue;}
        fail(`数组或对象元素间缺少有效分隔符`);
      }
      fail('数组或对象未闭合');
    }
    for(const [word,item] of [['true',true],['false',false],['null',null]])if(raw.startsWith(word,offset)){offset+=word.length;return item;}
    const number=/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(raw.slice(offset));
    if(number){offset+=number[0].length;const item=Number(number[0]);if(!Number.isFinite(item))fail('数值必须有限');return item;}
    fail('只允许 JSON 值，不支持表达式、注释或省略号');
  }
  const result=value();skip();if(offset!==raw.length)fail('结尾包含额外内容');if(!repairs)fail('无法安全修复格式');onRepair({repairs});return result;
}
