import Module from 'manifold-3d';
const wasm = await Module(); wasm.setup();
const { Manifold } = wasm;
function toGeo(man){
  const m=man.getMesh(); const st=m.numProp;
  const pos=new Float32Array(m.triVerts.length*3);
  for(let i=0;i<m.triVerts.length;i++){const s=m.triVerts[i]*st;pos[i*3]=m.vertProperties[s];pos[i*3+1]=m.vertProperties[s+1];pos[i*3+2]=m.vertProperties[s+2];}
  return { pos, idx: new Uint32Array(m.triVerts), numVert: m.vertProperties.length/st };
}
function check(g,label){
  const m=new Map();
  const key=i=>`${Math.round(g.pos[i*3]*1000)},${Math.round(g.pos[i*3+1]*1000)},${Math.round(g.pos[i*3+2]*1000)}`;
  for(let i=0;i<g.idx.length;i+=3){
    const t=[key(g.idx[i]),key(g.idx[i+1]),key(g.idx[i+2])];
    for(let k=0;k<3;k++){const a=t[k],b=t[(k+1)%3];const kk=a<b?a+'|'+b:b+'|'+a;m.set(kk,(m.get(kk)||0)+1);}
  }
  let bad=0,badCounts={};
  for(const v of m.values()) if(v!==2){bad++;badCounts[v]=(badCounts[v]||0)+1;}
  // 直接按索引检查（不焊接）
  const m2=new Map();
  for(let i=0;i<g.idx.length;i+=3){
    const t=[g.idx[i],g.idx[i+1],g.idx[i+2]];
    for(let k=0;k<3;k++){const a=t[k],b=t[(k+1)%3];const kk=a<b?a+'|'+b:b+'|'+a;m2.set(kk,(m2.get(kk)||0)+1);}
  }
  let bad2=0;
  for(const v of m2.values()) if(v!==2) bad2++;
  console.log(`${label}: verts ${g.numVert} tris ${g.idx.length/3} | 焊接后坏边 ${bad} ${JSON.stringify(badCounts)} | 按索引坏边 ${bad2}`);
}
check(toGeo(Manifold.cube([10,10,10],true)),'cube');
check(toGeo(Manifold.cylinder(10,3,3,32,false)),'cylinder');
const c=Manifold.cube([10,10,10],true).subtract(Manifold.cylinder(20,2,2,32,true).translate([0,0,5]));
check(toGeo(c),'cube-hole');
