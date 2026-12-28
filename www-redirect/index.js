// www.fangorn.network → fangorn.network, keeping the path and query.
export default {
  fetch(req) {
    const url = new URL(req.url);
    url.hostname = 'fangorn.network';
    return Response.redirect(url.toString(), 301);
  },
};
