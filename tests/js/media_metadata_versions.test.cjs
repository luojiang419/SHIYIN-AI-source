const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');const fs=require('node:fs');
test('server version wins over stale saved node and metadata dimensions still fetch once',async()=>{
 let calls=0;
 const window={addEventListener(){}};
 const context=vm.createContext({window,URL,location:{href:'http://localhost:3000/',origin:'http://localhost:3000'},Date,Map,
  fetch:async()=>{calls++;return {ok:true,json:async()=>({media_revision:'new-a',width:123,height:456})};}});
 vm.runInContext(fs.readFileSync('static/js/media-metadata-client.js','utf8'),context);
 const client=window.ShiyinMediaMetadata,url='/assets/input/a.png';
 client.registerBatch({[url]:'new-a'});
 client.register(url,{media_revision:'old-a'});
 assert.equal(client.revision(url),'new-a');
 const [first,second]=await Promise.all([client.get(url),client.get(url)]);
 assert.equal(calls,1);assert.equal(first.width,123);assert.equal(second.height,456);
 client.registerBatch({[url]:'newer-b'});
 assert.equal(client.revision(url),'newer-b');
});
