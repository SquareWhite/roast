// Side-effect stylesheet imports, handled by Vite.
declare module "*.css";
// Vite `?url` imports: the bundled file's URL.
declare module "*?url" {
  const url: string;
  export default url;
}
