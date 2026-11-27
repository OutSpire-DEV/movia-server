// 소개·대기자 페이지(GET /, /join). 외부 스크립트·글꼴·추적 없음. 색: 검정·회색·흰색 + 강조 하나(#ff4d2e)
export const LANDING_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>MOVIA · Dance next to the creator</title>
<meta name="description" content="Pick a creator's dance frame, dance next to them on your own camera, and share the clip.">
<style>
:root{--ink:#121212;--sub:#5b5b5b;--line:#e3e3e3;--paper:#fff;--soft:#f6f5f3;--accent:#ff4d2e;--ok:#14713a}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans",sans-serif}
main{max-width:980px;margin:0 auto;padding:20px 16px 56px}
header{display:flex;align-items:center;justify-content:space-between;padding:4px 0 24px}
.logo{font-weight:900;letter-spacing:.14em;font-size:15px}
.tag{font-size:13px;color:var(--sub)}
.hero{display:grid;grid-template-columns:1fr;gap:28px}
@media(min-width:820px){.hero{grid-template-columns:1.15fr .85fr;align-items:start}}
h1{font:800 clamp(32px,6vw,52px)/1.05 Georgia,"Times New Roman",serif;margin:0 0 14px;letter-spacing:-.01em}
h1 em{font-style:normal;color:var(--accent)}
.lead{font-size:18px;color:#2b2b2b;margin:0 0 22px;max-width:34em}
.steps{list-style:none;padding:0;margin:0 0 8px;display:grid;gap:10px}
.steps li{display:flex;gap:12px;align-items:baseline}
.steps b{font:700 13px/1 system-ui;color:var(--accent);min-width:22px}
figure{margin:0}
video,.poster{width:100%;max-width:360px;aspect-ratio:9/16;object-fit:cover;border-radius:14px;background:#111;display:block}
figcaption{font-size:12.5px;color:var(--sub);margin-top:8px;max-width:360px}
form{margin-top:36px;border-top:2px solid var(--ink);padding-top:22px;display:grid;gap:18px;max-width:640px}
h2{font:700 22px/1.25 Georgia,serif;margin:0}
label,legend{font-weight:600;font-size:15px}
fieldset{border:0;padding:0;margin:0;display:grid;gap:8px}
.row{display:flex;flex-wrap:wrap;gap:8px}
.opt{position:relative}
.opt input{position:absolute;opacity:0;inset:0;margin:0}
.opt span{display:inline-block;padding:9px 14px;border:1.5px solid var(--line);border-radius:999px;font-size:14.5px;cursor:pointer;background:var(--paper)}
.opt input:checked+span{border-color:var(--ink);background:var(--ink);color:#fff}
.opt input:focus-visible+span{outline:3px solid var(--accent);outline-offset:2px}
input[type=email],select{width:100%;font:inherit;padding:12px 14px;border:1.5px solid #cfcfcf;border-radius:10px;background:#fff}
input[type=email]:focus,select:focus{outline:3px solid var(--accent);outline-offset:1px;border-color:var(--ink)}
.hint{font-size:13px;color:var(--sub);margin:0}
.consent{display:flex;gap:10px;align-items:flex-start;font-weight:400;font-size:14px}
.consent input{margin-top:4px;width:18px;height:18px;accent-color:var(--ink)}
button{font:700 16px system-ui;padding:14px 20px;border:0;border-radius:12px;background:var(--accent);color:#fff;cursor:pointer;min-height:48px}
button:disabled{opacity:.6;cursor:wait}
.err{color:#b3261e;font-size:14px;min-height:1em;margin:0}
.done{display:none;border:2px solid var(--ok);border-radius:14px;padding:20px;margin-top:36px;max-width:640px}
.done h2{color:var(--ok)}
footer{margin-top:48px;font-size:12.5px;color:var(--sub);border-top:1px solid var(--line);padding-top:16px}
</style></head>
<body><main>
<header><span class="logo">MOVIA</span><span class="tag">Early access</span></header>
<section class="hero">
  <div>
    <h1>Dance <em>next to</em> the creator, in your own room.</h1>
    <p class="lead">Pick a creator's dance frame, stand in front of your phone, and MOVIA places them beside you on the same floor, matched to your light. Record, post, and share the clip.</p>
    <ol class="steps">
      <li><b>01</b><span>Choose a frame from a creator you follow. We launch with Tushar Shetty's choreography.</span></li>
      <li><b>02</b><span>Set your phone down, step back, and dance along. Move or resize the creator if you want.</span></li>
      <li><b>03</b><span>Our server blends you two together and you post it, or download it for Reels.</span></li>
    </ol>
  </div>
  <figure>
    <video src="/join/demo.mp4" poster="/join/poster.jpg" autoplay muted loop playsinline preload="metadata" aria-label="Sample: a dancer composited next to a person in a studio"></video>
    <figcaption>Sample made with test footage, not the creator's frames. Placement, shadow and color were done automatically. Footage: "Stanky Leg - Tutorial" by El Martial (<a href="https://creativecommons.org/licenses/by/3.0/" rel="license noopener">CC BY 3.0</a>) and "Maya con abanico" by Fabiola Mastache (<a href="https://creativecommons.org/licenses/by-sa/4.0/" rel="license noopener">CC BY-SA 4.0</a>), Wikimedia Commons, cut out, resized and composited by MOVIA.</figcaption>
  </figure>
</section>

<form id="f" novalidate>
  <h2>Get early access</h2>
  <div><label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required placeholder="you@example.com"></div>
  <fieldset><legend>You are a</legend><div class="row">
    <label class="opt"><input type="radio" name="role" value="fan" checked><span>Fan / dancer</span></label>
    <label class="opt"><input type="radio" name="role" value="creator"><span>Creator</span></label></div></fieldset>
  <fieldset><legend>Do you follow Tushar Shetty?</legend><div class="row">
    <label class="opt"><input type="radio" name="follows" value="yes"><span>Yes</span></label>
    <label class="opt"><input type="radio" name="follows" value="no"><span>No</span></label></div></fieldset>
  <fieldset><legend>A monthly creator membership: new frames every week, early challenges, no watermark. What would you pay?</legend><div class="row">
    <label class="opt"><input type="radio" name="price" value="free_only"><span>Only if free</span></label>
    <label class="opt"><input type="radio" name="price" value="inr_49"><span>₹49</span></label>
    <label class="opt"><input type="radio" name="price" value="inr_99"><span>₹99</span></label>
    <label class="opt"><input type="radio" name="price" value="inr_149"><span>₹149</span></label>
    <label class="opt"><input type="radio" name="price" value="inr_299"><span>₹299</span></label>
    <label class="opt"><input type="radio" name="price" value="usd_equivalent"><span>Outside India: about $1–3</span></label></div>
    <p class="hint">One answer is enough. We use it to set the launch price.</p></fieldset>
  <fieldset><legend>How often would you use it?</legend><div class="row">
    <label class="opt"><input type="radio" name="use" value="weekly"><span>Every week</span></label>
    <label class="opt"><input type="radio" name="use" value="monthly"><span>A few times a month</span></label>
    <label class="opt"><input type="radio" name="use" value="try_once"><span>Try it once</span></label>
    <label class="opt"><input type="radio" name="use" value="not_sure"><span>Not sure</span></label></div></fieldset>
  <div><label for="country">Country</label>
    <select id="country" name="country"><option value="">Prefer not to say</option><option value="IN">India</option><option value="US">United States</option><option value="GB">United Kingdom</option><option value="AE">United Arab Emirates</option><option value="SG">Singapore</option><option value="KR">South Korea</option><option value="CA">Canada</option><option value="AU">Australia</option></select></div>
  <label class="consent"><input type="checkbox" id="consent"> <span>Email me when MOVIA opens. I can ask for my email and answers to be deleted at any time.</span></label>
  <p class="err" id="err" role="alert"></p>
  <button id="go" type="submit">Join the waitlist</button>
</form>
<section class="done" id="done" aria-live="polite"><h2>You're on the list.</h2><p>We'll email you when the first frames open. Share this page with a friend you'd dance with.</p></section>

<footer>MOVIA is a hackathon project (Hack the Audience 2026). We store only your email and the answers above, never your name, phone or IP address. The creator's name and content belong to the creator.</footer>
</main>
<script>
(function(){
  var f=document.getElementById('f'),err=document.getElementById('err'),go=document.getElementById('go');
  var src=(new URLSearchParams(location.search).get('src')||'').replace(/[^\\w.-]/g,'').slice(0,40);
  function val(n){var x=f.querySelector('input[name="'+n+'"]:checked');return x?x.value:null}
  f.addEventListener('submit',function(e){
    e.preventDefault();err.textContent='';
    var email=document.getElementById('email').value.trim();
    if(!/^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(email)){err.textContent='Please enter a valid email.';return}
    if(!val('follows')){err.textContent='Please answer whether you follow Tushar Shetty.';return}
    if(!val('price')){err.textContent='Please pick one price answer.';return}
    if(!val('use')){err.textContent='Please pick how often you would use it.';return}
    if(!document.getElementById('consent').checked){err.textContent='Please tick the consent box so we can email you.';return}
    var body={email:email,role:val('role'),followsTushar:val('follows')==='yes',priceAnswer:val('price'),wouldUse:val('use'),consent:true};
    var c=document.getElementById('country').value;if(c)body.country=c;if(src)body.source=src;
    go.disabled=true;go.textContent='Sending…';
    fetch('/api/v1/waitlist',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
      .then(function(r){if(r.status===429)throw new Error('Too many tries. Please wait a minute.');if(!r.ok)throw new Error('Could not save. Please check your answers.');return r.json()})
      .then(function(){f.style.display='none';document.getElementById('done').style.display='block'})
      .catch(function(x){err.textContent=x.message;go.disabled=false;go.textContent='Join the waitlist'});
  });
})();
</script>
</body></html>`;
