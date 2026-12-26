/** The build puts fonts inside the player file. */
declare module "*.woff2" {
  const url: string;
  export default url;
}
