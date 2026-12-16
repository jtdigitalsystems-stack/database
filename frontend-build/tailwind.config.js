// Scans the served templates and first-party JS for Tailwind utility classes.
module.exports = {
  content: [
    "../templates/*.html",
    "../static/js/**/*.js",
    "../*.py"
  ],
  theme: { extend: {} },
  plugins: []
};
