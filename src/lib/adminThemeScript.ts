/**
 * Runs before the first paint on a full page load (root layout <head>), so an admin
 * in Day mode never sees a dark flash. Kept out of the "use client" module so the
 * server layout gets the plain string. Same key as src/lib/adminTheme.ts.
 */
export const ADMIN_THEME_SCRIPT = `(function(){try{if(location.pathname.indexOf("/admin")===0&&localStorage.getItem("adminTheme")==="day")document.documentElement.setAttribute("data-theme","day")}catch(e){}})()`;
