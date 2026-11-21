/** A boot script (inlined in the root layout's <head>, before any page code)
 *  that turns the browser's bare "Failed to fetch" into a message saying
 *  what to do.
 *
 *  In hosted mode an expired Cloudflare Access sign-in makes every request
 *  from an open page redirect to the Access login on another origin; the
 *  browser blocks that redirect and `fetch` rejects with a TypeError whose
 *  message ("Failed to fetch", "Load failed", "NetworkError ...") says
 *  nothing useful. So when a same-origin request fails that way, this asks
 *  `/api/me` without following redirects:
 *    - redirected, or 401: the sign-in has expired -> "reload the page";
 *    - no answer at all: the server is down or restarting -> "try again";
 *    - a normal answer: something else went wrong -> the original error.
 *  The replacement is still a TypeError (callers that treat a network error
 *  as "uncertain" keep doing so), with the original as its `cause`. Other
 *  origins and aborts (a DOMException, not a TypeError) pass through.
 */
export const SIGNED_OUT_MESSAGE = "Your sign-in has expired. Reload the page to sign in again.";
export const UNREACHABLE_MESSAGE = "Couldn't reach the server (it may be restarting). Wait a moment and try again.";

export const FETCH_GUARD = `(function(){
var f=window.fetch;if(!f||f.__msGuard)return;
function same(i){try{var u=typeof i==="string"?i:(i&&i.url)||String(i);return new URL(u,location.href).origin===location.origin;}catch(e){return false;}}
function guarded(input,init){
  return f.call(window,input,init).catch(function(err){
    if(!(err instanceof TypeError)||!same(input))throw err;
    return f.call(window,"/api/me",{redirect:"manual",cache:"no-store",credentials:"same-origin"}).then(
      function(r){return r.type==="opaqueredirect"||r.status===401||(r.status>=300&&r.status<400)?"out":"up";},
      function(){return "down";}).then(function(state){
        if(state==="up")throw err;
        var e=new TypeError(state==="out"?${JSON.stringify(SIGNED_OUT_MESSAGE)}:${JSON.stringify(UNREACHABLE_MESSAGE)});
        try{e.cause=err;}catch(x){}
        throw e;
      });
  });
}
guarded.__msGuard=true;window.fetch=guarded;
})();`;
