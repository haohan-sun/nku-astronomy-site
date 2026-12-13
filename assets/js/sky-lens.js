/* NKAA: optical post-processing of the three decorative sky canvases only.
 * Thin point-mass lens, beta = theta - theta_E^2 theta / |theta|^2.
 * A smooth outer cutoff makes the interaction local. No layout/DOM transforms.
 */
(function (root) {
  "use strict";
  var allowed = new Set(["skyField", "sky", "heroDust"]);
  function taper(r, E) {
    var t = Math.max(0, Math.min(1, (r / E - 3)));
    return 1 - t*t*(3-2*t);
  }
  function ray(x,y,cx,cy,E) {
    if (E <= 0) return [x,y];
    var dx=x-cx,dy=y-cy,r2=dx*dx+dy*dy;
    if (r2>=16*E*E) return [x,y];
    if (r2<1e-8) return null;
    var f=1-E*E/r2*taper(Math.sqrt(r2),E);
    return [cx+dx*f,cy+dy*f];
  }
  if (typeof module !== "undefined" && module.exports) module.exports={ray:ray};
  if (!root || !root.document) return;
  var doc=root.document, reduced=root.matchMedia("(prefers-reduced-motion: reduce)"), fine=root.matchMedia("(any-pointer: fine)");
  var enabled=!reduced.matches && fine.matches, p={x:0,y:0,tx:0,ty:0,power:0,inside:false,seen:false};
  var last=-1, initialized=false, gpu=null, gpuTried=false;
  function advance(now) {
    if (last===now) return;
    var dt=last<0?16:Math.min(50,Math.max(0,now-last));last=now;
    var k=1-Math.exp(-dt/85), target=enabled&&p.inside&&!reduced.matches&&fine.matches?1:0;
    p.x+=(p.tx-p.x)*k;p.y+=(p.ty-p.y)*k;p.power+=(target-p.power)*k;
    if(Math.abs(target-p.power)<.001)p.power=target;
  }
  function active(){return enabled&&p.inside||p.power>.002;}
  function toggleText() {
    var button=doc.getElementById("lens-toggle"), label=doc.getElementById("lens-text");
    if(button){button.disabled=reduced.matches||!fine.matches;button.setAttribute("aria-pressed",String(enabled&&!button.disabled));}
    if(label)label.textContent=enabled&&!reduced.matches&&fine.matches?"引力透镜 / 开启":"引力透镜 / 关闭";
  }
  function init(){
    if(initialized)return;initialized=true;
    var button=doc.getElementById("lens-toggle");
    if(button)button.addEventListener("click",function(){if(button.disabled)return;enabled=!enabled;toggleText();});
    root.addEventListener("pointermove",function(e){
      if(e.pointerType==="touch")return;
      p.tx=e.clientX;p.ty=e.clientY;
      if(!p.seen){p.x=p.tx;p.y=p.ty;p.seen=true;}
      p.inside=true;
    },{passive:true,capture:true});
    function leave(){p.inside=false;}
    doc.documentElement.addEventListener("pointerleave",leave);
    root.addEventListener("blur",leave);
    doc.addEventListener("visibilitychange",function(){if(doc.hidden){leave();p.power=0;}last=-1;});
    function capability(){enabled=!reduced.matches&&fine.matches;if(!enabled){p.power=0;p.inside=false;}toggleText();}
    [reduced,fine].forEach(function(m){if(m.addEventListener)m.addEventListener("change",capability);else m.addListener(capability);});
    toggleText();
  }
  var vertex="attribute vec2 a; void main(){gl_Position=vec4(a,0.,1.);}";
  var fragment=[
    "precision highp float;",
    "uniform sampler2D u_source;",
    "uniform vec2 u_size,u_origin,u_center,u_scale;",
    "uniform float u_height,u_E;",
    "vec4 traceRay(vec2 pixel){",
    " vec2 d=(pixel-u_center)/u_scale; float r2=dot(d,d);",
    " if(r2<1.e-8)return vec4(0.);",
    " float f=1.-u_E*u_E/r2*(1.-smoothstep(3.*u_E,4.*u_E,sqrt(r2)));",
    " vec2 q=u_center+u_scale*d*f;",
    " if(any(lessThan(q,vec2(0.)))||any(greaterThanEqual(q,u_size)))return vec4(0.);",
    " return texture2D(u_source,q/u_size);",
    "}",
    "void main(){",
    " vec2 xy=u_origin+vec2(gl_FragCoord.x,u_height-gl_FragCoord.y);",
    " float r=length((xy-u_center)/u_scale);",
    " if(r>=4.*u_E){gl_FragColor=texture2D(u_source,xy/u_size);return;}",
    " vec4 s=vec4(0.);",
    " if(r>1.5*u_E){",
    "  for(int j=0;j<2;j++){for(int i=0;i<2;i++){",
    "   s+=traceRay(xy+(vec2(float(i),float(j))+vec2(.5))/2.-vec2(.5));",
    "  }} gl_FragColor=s/4.;return;",
    " }",
    " for(int j=0;j<4;j++){for(int i=0;i<4;i++){",
    "  s+=traceRay(xy+(vec2(float(i),float(j))+vec2(.5))/4.-vec2(.5));",
    " }}",
    " gl_FragColor=s/16.;",
    "}"
  ].join("\n");
  function createGPU(){
    try{
      var c=doc.createElement("canvas");
      var gl=c.getContext("webgl",{alpha:true,antialias:false,premultipliedAlpha:true,preserveDrawingBuffer:true,depth:false,stencil:false});
      if(!gl)return null;
      function shader(type,src){
        var s=gl.createShader(type);gl.shaderSource(s,src);gl.compileShader(s);
        if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s));
        return s;
      }
      var program=gl.createProgram();
      gl.attachShader(program,shader(gl.VERTEX_SHADER,vertex));gl.attachShader(program,shader(gl.FRAGMENT_SHADER,fragment));
      gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
      var buf=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buf);
      gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),gl.STATIC_DRAW);
      var a=gl.getAttribLocation(program,"a"),tex=gl.createTexture(),u={};
      ["u_source","u_size","u_origin","u_center","u_scale","u_height","u_E"].forEach(function(n){u[n]=gl.getUniformLocation(program,n);});
      c.addEventListener("webglcontextlost",function(e){e.preventDefault();gpu=null;gpuTried=true;});
      return {c:c,gl:gl,program:program,buf:buf,a:a,tex:tex,u:u,max:gl.getParameter(gl.MAX_TEXTURE_SIZE)};
    }catch(e){return null;}
  }
  function drawGPU(canvas,ctx,b){
    if(!gpuTried){gpuTried=true;gpu=createGPU();}
    if(!gpu||canvas.width>gpu.max||canvas.height>gpu.max)return false;
    try{
      var g=gpu,gl=g.gl,u=g.u;
      if(g.c.width<b.w)g.c.width=b.w;
      if(g.c.height<b.h)g.c.height=b.h;
      gl.viewport(0,g.c.height-b.h,b.w,b.h);
      gl.disable(gl.BLEND);gl.disable(gl.SCISSOR_TEST);
      gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(g.program);gl.bindBuffer(gl.ARRAY_BUFFER,g.buf);
      gl.enableVertexAttribArray(g.a);gl.vertexAttribPointer(g.a,2,gl.FLOAT,false,0,0);
      gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,g.tex);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,canvas);
      gl.uniform1i(u.u_source,0);gl.uniform2f(u.u_size,canvas.width,canvas.height);
      gl.uniform2f(u.u_origin,b.x,b.y);gl.uniform2f(u.u_center,b.cx,b.cy);
      gl.uniform2f(u.u_scale,b.sx,b.sy);gl.uniform1f(u.u_height,g.c.height);gl.uniform1f(u.u_E,b.E);
      gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
      if(gl.getError()!==gl.NO_ERROR)return false;
      ctx.save();try{
        ctx.setTransform(1,0,0,1,0,0);ctx.globalAlpha=1;ctx.globalCompositeOperation="source-over";
        ctx.clearRect(b.x,b.y,b.w,b.h);ctx.drawImage(g.c,0,0,b.w,b.h,b.x,b.y,b.w,b.h);
      }finally{ctx.restore();}
      return true;
    }catch(e){gpu=null;return false;}
  }
  function drawCPU(canvas,ctx,b){
    // Exact inverse mapping with premultiplied bilinear interpolation.
    var W=canvas.width,H=canvas.height,src;
    try{src=ctx.getImageData(0,0,W,H).data;}catch(e){return;}
    var out=ctx.createImageData(b.w,b.h),dst=out.data;
    var E=b.E,cx=b.cx/b.sx,cy=b.cy/b.sy;
    for(var j=0;j<b.h;j++)for(var i=0;i<b.w;i++){
      var px=b.x+i+.5,py=b.y+j+.5,idx=(j*b.w+i)*4;
      var dx=(px-b.cx)/b.sx,dy=(py-b.cy)/b.sy;
      if(dx*dx+dy*dy>=16*E*E){
        var a=((b.y+j)*W+b.x+i)*4;dst.set(src.subarray(a,a+4),idx);continue;
      }
      var R=0,G=0,B=0,A=0;
      for(var v=0;v<2;v++)for(var u=0;u<2;u++){
        var q=ray((px+(u-.5)*.5)/b.sx,(py+(v-.5)*.5)/b.sy,cx,cy,E);
        if(!q)continue;
        var X=q[0]*b.sx-.5,Y=q[1]*b.sy-.5,ix=Math.floor(X),iy=Math.floor(Y),fx=X-ix,fy=Y-iy;
        for(var yy=0;yy<2;yy++)for(var xx=0;xx<2;xx++){
          var sx=ix+xx,sy=iy+yy;if(sx<0||sy<0||sx>=W||sy>=H)continue;
          var z=(sy*W+sx)*4,w=(xx?fx:1-fx)*(yy?fy:1-fy)*src[z+3];
          A+=w;R+=src[z]*w;G+=src[z+1]*w;B+=src[z+2]*w;
        }
      }
      if(A){dst[idx]=R/A;dst[idx+1]=G/A;dst[idx+2]=B/A;dst[idx+3]=A/4;}
    }
    ctx.putImageData(out,b.x,b.y);
  }
  function apply(canvas,ctx,now){
    if(!canvas||!allowed.has(canvas.id)||!ctx)return;
    advance(now);
    if(p.power<.002||reduced.matches||!fine.matches)return;
    var rect=canvas.getBoundingClientRect();
    if(!rect.width||!rect.height||!canvas.width||!canvas.height)return;
    var E=Math.min(68,Math.max(39,root.innerWidth*.047))*p.power;
    if(E<.5)return;
    var sx=canvas.width/rect.width,sy=canvas.height/rect.height;
    var cx=(p.x-rect.left)*sx,cy=(p.y-rect.top)*sy;
    var x=Math.max(0,Math.floor(cx-4*E*sx)),y=Math.max(0,Math.floor(cy-4*E*sy));
    var x1=Math.min(canvas.width,Math.ceil(cx+4*E*sx)),y1=Math.min(canvas.height,Math.ceil(cy+4*E*sy));
    if(x1<=x||y1<=y)return;
    var b={x:x,y:y,w:x1-x,h:y1-y,cx:cx,cy:cy,sx:sx,sy:sy,E:E};
    if(!drawGPU(canvas,ctx,b))drawCPU(canvas,ctx,b);
  }
  root.NKAASkyLens={init:init,apply:apply,isActive:active,ray:ray};
})(typeof window==="undefined"?null:window);
