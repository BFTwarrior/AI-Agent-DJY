// Serialized into an isolated world or a host evaluate call. No module captures.
export function render({id, state, readOnly = false}) {
  function sample() {
    let doc = document, x = state.x, y = state.y;
    let el = doc.elementFromPoint(x,y);
    let cursorSource = "css";
    // Respect origin boundaries and open shadow trees. Bound nesting and cycles.
    for (let depth = 0; el && depth < 12; depth++) {
      const child = el.shadowRoot?.elementFromPoint?.(x,y);
      if (child && child !== el) { el = child; continue; }
      if (el.localName !== "iframe") break;
      const frame = el.contentDocument;
      if (!frame) { cursorSource = "frame-fallback"; break; }
      const rect = el.getBoundingClientRect();
      x = (x-rect.left)*el.offsetWidth/rect.width-el.clientLeft;
      y = (y-rect.top)*el.offsetHeight/rect.height-el.clientTop;
      doc = frame;
      el = doc.elementFromPoint(x,y);
    }
    const style = el && doc.defaultView.getComputedStyle(el);
    const css = style?.cursor || "auto";
    // Never fetch a page-supplied cursor URL or return its content to the caller.
    const custom = css.includes("url(");
    let shape = css.split(",").at(-1).trim().replace(/^-webkit-/, "");
    if (shape === "auto") {
      if (cursorSource === "css") cursorSource = "auto";
      shape = "default";
      if (el?.closest?.("a[href],area[href]")) shape = "pointer";
      else if (el?.isContentEditable || el?.matches?.("textarea,input:is([type=text],[type=search],[type=email],[type=url],[type=tel],[type=password],:not([type]))")) {
        if (!el.disabled) shape = "text";
      } else if (el && style.userSelect !== "none" && !el.closest?.("button,select,input")) {
        const range = doc.caretRangeFromPoint?.(x,y);
        const node = range?.startContainer;
        if (node?.nodeType === 3 && el.contains(node) && node.length) {
          const i = Math.min(range.startOffset,node.length-1);
          range.setStart(node,Math.max(0,i-1));
          range.setEnd(node,i+1);
          if ([...range.getClientRects()].some(r => x>=r.left && x<=r.right && y>=r.top && y<=r.bottom))
            shape = "text";
        }
      }
    }
    if (custom) cursorSource = "custom-fallback";
    if (shape === "grab" && state.pressed) shape = "grabbing";
    return {shape,cursorSource};
  }
  if (readOnly) return sample();
  const root = document.documentElement;
  if (!root) return false;
  let host = document.querySelector('[data-djy-browser-pointer="' + id + '"]');
  if (!host) {
    host = document.createElement("div");
    host.dataset.djyBrowserPointer = id;
    host.setAttribute("aria-hidden","true");
    host.style.cssText = "all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none!important";
    host.attachShadow({mode:"open"});
    root.append(host);
  }
  // A fresh paint invalidates the previous stationary-hover watcher.
  clearTimeout(host.hoverTimer);
  const token = host.dataset.paint = String((Number(host.dataset.paint)||0)+1);
  Object.assign(host.dataset,{x:String(state.x),y:String(state.y),pressed:String(!!state.pressed)});
  host.style.transform = "translate("+state.x+"px,"+state.y+"px)";
  host.style.display = state.visible === false ? "none" : "block";
  function draw(shape) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns,"svg");
    svg.setAttribute("viewBox","0 0 32 32");
    svg.style.cssText = "position:absolute;width:32px;height:32px;overflow:visible;pointer-events:none";
    let hot = [16,16];
    const arrow = "M4.75 3.75V19L8 15.8L10.7 21.25L13.4 20L10.8 14.4H15.25Z";
    const bar = "M2 16L9 9V14H23V9L30 16L23 23V18H9V23Z";
    const beam = "M11 4Q16 4 16 7Q16 4 21 4M16 7V25M11 28Q16 28 16 25Q16 28 21 28";
    // Compensate for each silhouette scale. Open strokes expose two colored edges.
    const size = () => shape === "text" || shape === "vertical-text" ? 0.57 :
      shape === "pointer" ? 0.78 : hot[0] === 4 ? 1.16 : 0.76;
    // Normalize each contour to 112 units. Seven overlapping dashes advance
    // together by one perimeter per lap. The black interior never rotates.
    function path(d, angle=0, line=false) {
      const rim = 1 / size();
      const group = document.createElementNS(ns,"g");
      if (angle) group.setAttribute("transform","rotate("+angle+" 16 16)");
      svg.append(group);
      const colors = ["#ff2459","#ff8315","#ffdf20","#0be77c","#00cfff","#595aff","#cf38ff"];
      for (const contour of d.split(/(?=M)/)) {
        const p = document.createElementNS(ns,"path");
        p.setAttribute("d",contour);
        p.setAttribute("stroke-linejoin","round");
        p.setAttribute("stroke-linecap","round");
        p.setAttribute("fill",line?"none":"#000");
        p.setAttribute("stroke","#000");
        p.setAttribute("stroke-width",String(line ? 2.1 + 2 * rim : rim));
        group.append(p);
        for (const [index,color] of colors.entries()) {
          const band = p.cloneNode();
          band.setAttribute("fill","none");
          band.setAttribute("stroke",color);
          band.setAttribute("pathLength","112");
          band.setAttribute("stroke-dasharray","17 95");
          band.setAttribute("stroke-linecap","butt");
          const offset = -16*index;
          band.setAttribute("stroke-dashoffset",String(offset));
          group.append(band);
          band.animate?.([{strokeDashoffset:String(offset)},{strokeDashoffset:String(offset-112)}],
            {duration:4800,iterations:Infinity,easing:"linear"});
        }
        if (line) {
          const ink = p.cloneNode();
          ink.setAttribute("stroke-width","2.1");
          group.append(ink);
        }
      }
      return group;
    }
    function busy(cx,cy,r) {
      const ring = path("M"+cx+" "+(cy-r)+"a"+r+" "+r+" 0 1 1 -"+r+" "+r,0,true);
      ring.style.transformOrigin = cx+"px "+cy+"px";
      ring.animate?.([{transform:"rotate(0deg)"},{transform:"rotate(360deg)"}],{duration:2400,iterations:Infinity});
    }
    switch (shape) {
      case "none": break;
      case "pointer":
        hot=[12,3];
        path("M12 3Q10 3 10 5V17L7 14Q3 12 3 16L10 26V29H24V26Q27 22 27 14Q27 11 23 12V15V12Q22 9 19 10V15V10Q17 8 14 9V15V5Q14 3 12 3Z"); break;
      case "grab":
        path("M9 27L2 16Q2 12 6 14L10 18L6 7Q7 3 10 6L14 15L12 4Q14 1 16 4L18 14L19 5Q21 2 23 6L22 15L26 9Q30 8 29 12L26 24L23 29H10Z"); break;
      case "grabbing":
        path("M9 26L4 19Q2 14 7 15L10 18L7 12Q6 8 11 8L13 13L12 8Q14 5 17 7L18 13V8Q21 6 23 9V14Q27 10 28 15L26 24L23 28H10Z"); break;
      case "text": case "vertical-text": path(beam,shape==="text"?0:90,true); break;
      case "crosshair": case "cell":
        path("M16 2V30M2 16H30",0,true);
        if (shape==="cell") path("M11 11H21V21H11Z",0,true); break;
      case "move": case "all-scroll":
        path("M16 1L22 8H18V14H24V10L31 16L24 22V18H18V24H22L16 31L10 24H14V18H8V22L1 16L8 10V14H14V8H10Z"); break;
      case "e-resize": case "w-resize": case "ew-resize": case "col-resize": path(bar); break;
      case "s-resize": case "n-resize": case "ns-resize": case "row-resize": path(bar,90); break;
      case "nw-resize": case "se-resize": case "nwse-resize": path(bar,45); break;
      case "ne-resize": case "sw-resize": case "nesw-resize": path(bar,-45); break;
      case "no-drop": case "not-allowed":
        path("M16 5A11 11 0 1 0 16 27A11 11 0 1 0 16 5M8 8L24 24",0,true); break;
      case "zoom-in": case "zoom-out":
        hot=[13,13];path("M13 4A9 9 0 1 0 13 22A9 9 0 1 0 13 4M20 20L29 29M9 13H17"+(shape==="zoom-in"?"M13 9V17":""),0,true);break;
      case "wait": busy(16,16,10); break;
      default:
        hot=[4,3];path(arrow);
        if (shape==="progress") busy(18,7,4);
        if (shape==="help") path("M15 5C15 1 23 1 21 6L18 8V9M18 12V12.2",0,true);
        if (shape==="copy") path("M24 4V14M19 9H29",0,true);
        if (shape==="alias") path("M18 12Q18 6 28 6M24 2L28 6L24 10",0,true);
        if (shape==="context-menu") path("M17 2H30V14H17ZM20 6H27M20 10H27",0,true);
    }
    // Size the silhouette, not the transparent Windows cursor bitmap.
    // Scaling around the hotspot keeps the hit point fixed at any DPR.

    const scale = size();
    svg.style.transformOrigin = hot[0]+"px "+hot[1]+"px";
    svg.style.transform = "scale("+scale+")";
    svg.style.left = -hot[0]+"px";
    svg.style.top = -hot[1]+"px";
    host.shadowRoot.replaceChildren(svg);
  }
  function refresh() {
    const result = sample();
    if (host.dataset.theme !== "flow" || host.dataset.shape !== result.shape || !host.shadowRoot.firstChild) draw(result.shape);
    Object.assign(host.dataset,result,{theme:"flow"});
    return result;
  }
  const result = refresh();
  if (state.visible !== false) {
    // Poll CSS changes under a stationary cursor, without accumulating observers.
    host.hoverTimer = setTimeout(function tick() {
      if (!host.isConnected || host.dataset.paint !== token) return;
      if (!document.hidden) refresh();
      host.hoverTimer = setTimeout(tick,document.hidden ? 1500 : 120);
    },120);
  }
  return result;
}
