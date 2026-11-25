/**
 * Exact lowercase filename-to-Monaco language ID mapping for extensionless files
 * and well-known dotfiles.
 */
export const FILENAME_LANGUAGE_MAP: Readonly<Record<string, string>> = {
  dockerfile: 'dockerfile',
  containerfile: 'dockerfile',
  '.dockerfile': 'dockerfile',
  makefile: 'shell',
  gnumakefile: 'shell',
  gemfile: 'ruby',
  rakefile: 'ruby',
  vagrantfile: 'ruby',
  podfile: 'ruby',
  fastfile: 'ruby',
  appfile: 'ruby',
  matchfile: 'ruby',
  jenkinsfile: 'java',
  '.env': 'ini',
  '.editorconfig': 'ini',
  '.gitconfig': 'ini',
  '.npmrc': 'ini',
  '.yarnrc': 'ini',
  '.gitignore': 'ini',
  '.dockerignore': 'ini',
  '.npmignore': 'ini',
  '.eslintignore': 'ini',
  '.prettierignore': 'ini',
  '.eslintrc': 'json',
  '.prettierrc': 'json',
  '.babelrc': 'json',
  '.swcrc': 'json',
  '.hintrc': 'json',
  '.bashrc': 'shell',
  '.bash_profile': 'shell',
  '.bash_logout': 'shell',
  '.zshrc': 'shell',
  '.zprofile': 'shell',
  '.profile': 'shell',
};

/**
 * Lowercase file extension-to-Monaco built-in language ID mapping.
 */
export const EXTENSION_LANGUAGE_MAP: Readonly<Record<string, string>> = {
  // C# / .NET
  cs: 'csharp',
  csx: 'csharp',
  cake: 'csharp',
  razor: 'razor',
  cshtml: 'razor',
  fs: 'fsharp',
  fsi: 'fsharp',
  fsx: 'fsharp',
  fsscript: 'fsharp',
  vb: 'vb',
  vbs: 'vb',

  // TypeScript / JavaScript
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  coffee: 'coffeescript',

  // Web / Markup / Styles
  html: 'html',
  htm: 'html',
  xhtml: 'html',
  vue: 'html',
  svelte: 'html',
  astro: 'html',
  css: 'css',
  scss: 'scss',
  less: 'less',
  hbs: 'handlebars',
  handlebars: 'handlebars',
  pug: 'pug',
  jade: 'pug',
  liquid: 'liquid',
  twig: 'twig',

  // Data / Config / Serialization
  json: 'json',
  jsonc: 'json',
  json5: 'json',
  arb: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  xml: 'xml',
  xsd: 'xml',
  xsl: 'xml',
  xslt: 'xml',
  svg: 'xml',
  xaml: 'xml',
  axaml: 'xml',
  csproj: 'xml',
  vbproj: 'xml',
  fsproj: 'xml',
  props: 'xml',
  targets: 'xml',
  nuspec: 'xml',
  resx: 'xml',
  config: 'xml',
  plist: 'xml',
  slnx: 'xml',
  wsdl: 'xml',
  manifest: 'xml',
  ini: 'ini',
  cfg: 'ini',
  conf: 'ini',
  properties: 'ini',
  toml: 'ini',
  env: 'ini',
  sln: 'ini',
  graphql: 'graphql',
  gql: 'graphql',
  proto: 'proto',

  // Documentation
  md: 'markdown',
  markdown: 'markdown',
  mdown: 'markdown',
  mkd: 'markdown',
  mdx: 'mdx',
  rst: 'restructuredtext',

  // Systems / Native
  c: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  hxx: 'cpp',
  h: 'cpp',
  ino: 'cpp',
  m: 'objective-c',
  mm: 'objective-c',
  go: 'go',
  rs: 'rust',
  swift: 'swift',
  pas: 'pascal',
  pp: 'pascal',
  dpr: 'pascal',

  // JVM
  java: 'java',
  jav: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  scala: 'scala',
  sc: 'scala',
  sbt: 'scala',
  groovy: 'java',
  gradle: 'java',
  clj: 'clojure',
  cljs: 'clojure',
  cljc: 'clojure',
  edn: 'clojure',

  // Scripting / Dynamic
  py: 'python',
  pyw: 'python',
  pyi: 'python',
  rb: 'ruby',
  rbx: 'ruby',
  rjs: 'ruby',
  gemspec: 'ruby',
  rake: 'ruby',
  php: 'php',
  phtml: 'php',
  dart: 'dart',
  lua: 'lua',
  pl: 'perl',
  pm: 'perl',
  r: 'r',
  rmd: 'r',
  ex: 'elixir',
  exs: 'elixir',
  jl: 'julia',

  // Shell / DevOps / IaC
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  ksh: 'shell',
  fish: 'shell',
  mk: 'shell',
  ps1: 'powershell',
  psm1: 'powershell',
  psd1: 'powershell',
  bat: 'bat',
  cmd: 'bat',
  dockerfile: 'dockerfile',
  tf: 'hcl',
  tfvars: 'hcl',
  hcl: 'hcl',
  bicep: 'bicep',

  // Database / Query
  sql: 'sql',
  ddl: 'sql',
  dml: 'sql',
  mysql: 'mysql',
  pgsql: 'pgsql',
  cypher: 'cypher',
  cql: 'cypher',

  // Smart Contracts
  sol: 'sol',

  // Plaintext
  txt: 'plaintext',
  log: 'plaintext',
};

function lookupLanguage(
  map: Readonly<Record<string, string>>,
  key: string,
): string | undefined {
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

/**
 * Resolves a file path or filename to a built-in Monaco Editor language ID,
 * defaulting to `'plaintext'` when the file type is unknown or empty.
 */
export function getMonacoLanguage(filePath: string): string {
  const trimmed = filePath.trim();
  if (!trimmed) {
    return 'plaintext';
  }

  const segments = trimmed.split(/[\\/]/);
  const baseName = (segments[segments.length - 1] ?? '').toLowerCase();
  if (!baseName) {
    return 'plaintext';
  }

  const exactMatch = lookupLanguage(FILENAME_LANGUAGE_MAP, baseName);
  if (exactMatch) {
    return exactMatch;
  }

  if (baseName.startsWith('dockerfile.') || baseName.startsWith('containerfile.')) {
    return 'dockerfile';
  }
  if (baseName.startsWith('.env.')) {
    return 'ini';
  }
  if (
    baseName.endsWith('.csproj.user') ||
    baseName.endsWith('.vbproj.user') ||
    baseName.endsWith('.fsproj.user')
  ) {
    return 'xml';
  }

  const lastDot = baseName.lastIndexOf('.');
  if (lastDot > 0 && lastDot < baseName.length - 1) {
    return lookupLanguage(EXTENSION_LANGUAGE_MAP, baseName.slice(lastDot + 1)) ?? 'plaintext';
  }

  return 'plaintext';
}
