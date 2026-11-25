import { describe, it, expect } from 'vitest';
import { getMonacoLanguage } from './monacoLanguage.js';

describe('getMonacoLanguage', () => {
  describe('C# and .NET ecosystem', () => {
    it.each([
      ['Program.cs', 'csharp'],
      ['script.csx', 'csharp'],
      ['build.cake', 'csharp'],
      ['Components/Counter.razor', 'razor'],
      ['Views/Home/Index.cshtml', 'razor'],
      ['Domain.fs', 'fsharp'],
      ['Signature.fsi', 'fsharp'],
      ['Scratch.fsx', 'fsharp'],
      ['Script.fsscript', 'fsharp'],
      ['Module1.vb', 'vb'],
      ['Helper.vbs', 'vb'],
      ['MyApp.csproj', 'xml'],
      ['LegacyApp.vbproj', 'xml'],
      ['FunctionalApp.fsproj', 'xml'],
      ['Directory.Build.props', 'xml'],
      ['Directory.Build.targets', 'xml'],
      ['Package.nuspec', 'xml'],
      ['MainWindow.xaml', 'xml'],
      ['App.axaml', 'xml'],
      ['Resources.resx', 'xml'],
      ['Web.config', 'xml'],
      ['MyApp.slnx', 'xml'],
      ['MyApp.csproj.user', 'xml'],
      ['LegacyApp.vbproj.user', 'xml'],
      ['FunctionalApp.fsproj.user', 'xml'],
      ['MyApp.sln', 'ini'],
    ])('resolves %s to %s', (filePath, expected) => {
      expect(getMonacoLanguage(filePath)).toBe(expected);
    });
  });

  describe('common languages across categories', () => {
    it.each([
      // TypeScript / JavaScript
      ['index.ts', 'typescript'],
      ['Component.tsx', 'typescript'],
      ['module.mts', 'typescript'],
      ['module.cts', 'typescript'],
      ['index.js', 'javascript'],
      ['Component.jsx', 'javascript'],
      ['module.mjs', 'javascript'],
      ['module.cjs', 'javascript'],
      ['legacy.coffee', 'coffeescript'],

      // Web / Markup / Styles
      ['index.html', 'html'],
      ['page.htm', 'html'],
      ['doc.xhtml', 'html'],
      ['App.vue', 'html'],
      ['Widget.svelte', 'html'],
      ['Layout.astro', 'html'],
      ['styles.css', 'css'],
      ['styles.scss', 'scss'],
      ['styles.less', 'less'],
      ['email.hbs', 'handlebars'],
      ['template.handlebars', 'handlebars'],
      ['view.pug', 'pug'],
      ['legacy.jade', 'pug'],
      ['theme.liquid', 'liquid'],
      ['page.twig', 'twig'],

      // Data / Config / Serialization
      ['package.json', 'json'],
      ['tsconfig.jsonc', 'json'],
      ['config.json5', 'json'],
      ['app_en.arb', 'json'],
      ['config.yaml', 'yaml'],
      ['.github/workflows/ci.yml', 'yaml'],
      ['data.xml', 'xml'],
      ['schema.xsd', 'xml'],
      ['transform.xsl', 'xml'],
      ['transform.xslt', 'xml'],
      ['logo.svg', 'xml'],
      ['Info.plist', 'xml'],
      ['service.wsdl', 'xml'],
      ['app.manifest', 'xml'],
      ['settings.ini', 'ini'],
      ['app.cfg', 'ini'],
      ['nginx.conf', 'ini'],
      ['application.properties', 'ini'],
      ['Cargo.toml', 'ini'],
      ['dev.env', 'ini'],
      ['schema.graphql', 'graphql'],
      ['queries.gql', 'graphql'],
      ['messages.proto', 'proto'],

      // Documentation
      ['README.md', 'markdown'],
      ['CHANGELOG.markdown', 'markdown'],
      ['notes.mdown', 'markdown'],
      ['guide.mkd', 'markdown'],
      ['docs.mdx', 'mdx'],
      ['manual.rst', 'restructuredtext'],

      // Systems / Native
      ['main.c', 'c'],
      ['engine.cpp', 'cpp'],
      ['parser.cc', 'cpp'],
      ['lexer.cxx', 'cpp'],
      ['engine.hpp', 'cpp'],
      ['engine.hh', 'cpp'],
      ['engine.hxx', 'cpp'],
      ['engine.h', 'cpp'],
      ['sketch.ino', 'cpp'],
      ['Delegate.m', 'objective-c'],
      ['Bridge.mm', 'objective-c'],
      ['main.go', 'go'],
      ['lib.rs', 'rust'],
      ['App.swift', 'swift'],
      ['Unit1.pas', 'pascal'],
      ['Program.pp', 'pascal'],
      ['Project.dpr', 'pascal'],

      // JVM
      ['Main.java', 'java'],
      ['Helper.jav', 'java'],
      ['Main.kt', 'kotlin'],
      ['build.gradle.kts', 'kotlin'],
      ['App.scala', 'scala'],
      ['script.sc', 'scala'],
      ['build.sbt', 'scala'],
      ['Jenkins.groovy', 'java'],
      ['build.gradle', 'java'],
      ['core.clj', 'clojure'],
      ['app.cljs', 'clojure'],
      ['shared.cljc', 'clojure'],
      ['deps.edn', 'clojure'],

      // Scripting / Dynamic
      ['app.py', 'python'],
      ['gui.pyw', 'python'],
      ['stubs.pyi', 'python'],
      ['server.rb', 'ruby'],
      ['ext.rbx', 'ruby'],
      ['view.rjs', 'ruby'],
      ['pkg.gemspec', 'ruby'],
      ['tasks.rake', 'ruby'],
      ['index.php', 'php'],
      ['template.phtml', 'php'],
      ['main.dart', 'dart'],
      ['init.lua', 'lua'],
      ['script.pl', 'perl'],
      ['Module.pm', 'perl'],
      ['analysis.r', 'r'],
      ['report.rmd', 'r'],
      ['router.ex', 'elixir'],
      ['mix.exs', 'elixir'],
      ['compute.jl', 'julia'],

      // Shell / DevOps / IaC
      ['deploy.sh', 'shell'],
      ['init.bash', 'shell'],
      ['prompt.zsh', 'shell'],
      ['env.ksh', 'shell'],
      ['config.fish', 'shell'],
      ['rules.mk', 'shell'],
      ['deploy.ps1', 'powershell'],
      ['helpers.psm1', 'powershell'],
      ['module.psd1', 'powershell'],
      ['run.bat', 'bat'],
      ['build.cmd', 'bat'],
      ['api.dockerfile', 'dockerfile'],
      ['main.tf', 'hcl'],
      ['prod.tfvars', 'hcl'],
      ['vault.hcl', 'hcl'],
      ['infra.bicep', 'bicep'],

      // Database / Query
      ['query.sql', 'sql'],
      ['schema.ddl', 'sql'],
      ['seed.dml', 'sql'],
      ['proc.mysql', 'mysql'],
      ['func.pgsql', 'pgsql'],
      ['graph.cypher', 'cypher'],
      ['schema.cql', 'cypher'],

      // Smart Contracts
      ['Token.sol', 'sol'],

      // Plaintext
      ['notes.txt', 'plaintext'],
      ['output.log', 'plaintext'],
    ])('resolves %s to %s', (filePath, expected) => {
      expect(getMonacoLanguage(filePath)).toBe(expected);
    });
  });

  describe('special and extensionless filenames', () => {
    it.each([
      ['Dockerfile', 'dockerfile'],
      ['Dockerfile.prod', 'dockerfile'],
      ['Containerfile', 'dockerfile'],
      ['Containerfile.dev', 'dockerfile'],
      ['.dockerfile', 'dockerfile'],
      ['Makefile', 'shell'],
      ['GNUmakefile', 'shell'],
      ['Gemfile', 'ruby'],
      ['Rakefile', 'ruby'],
      ['Vagrantfile', 'ruby'],
      ['Podfile', 'ruby'],
      ['Fastfile', 'ruby'],
      ['Appfile', 'ruby'],
      ['Matchfile', 'ruby'],
      ['Jenkinsfile', 'java'],
      ['.env', 'ini'],
      ['.env.local', 'ini'],
      ['.env.production', 'ini'],
      ['.editorconfig', 'ini'],
      ['.gitconfig', 'ini'],
      ['.npmrc', 'ini'],
      ['.yarnrc', 'ini'],
      ['.gitignore', 'ini'],
      ['.dockerignore', 'ini'],
      ['.npmignore', 'ini'],
      ['.eslintignore', 'ini'],
      ['.prettierignore', 'ini'],
      ['.eslintrc', 'json'],
      ['.prettierrc', 'json'],
      ['.babelrc', 'json'],
      ['.swcrc', 'json'],
      ['.hintrc', 'json'],
      ['.bashrc', 'shell'],
      ['.bash_profile', 'shell'],
      ['.bash_logout', 'shell'],
      ['.zshrc', 'shell'],
      ['.zprofile', 'shell'],
      ['.profile', 'shell'],
    ])('resolves %s to %s', (filePath, expected) => {
      expect(getMonacoLanguage(filePath)).toBe(expected);
    });
  });

  describe('paths, casing, multi-dot filenames, and edge cases', () => {
    it('handles Windows backslash and POSIX forward-slash paths', () => {
      expect(getMonacoLanguage('D:\\Work\\App\\Program.cs')).toBe('csharp');
      expect(getMonacoLanguage('C:\\repo\\deploy\\Dockerfile.prod')).toBe('dockerfile');
      expect(getMonacoLanguage('/home/dev/app/src/main.rs')).toBe('rust');
      expect(getMonacoLanguage('services/api/.env.local')).toBe('ini');
    });

    it('matches filenames and extensions case-insensitively', () => {
      expect(getMonacoLanguage('Program.CS')).toBe('csharp');
      expect(getMonacoLanguage('SCRIPT.PS1')).toBe('powershell');
      expect(getMonacoLanguage('DOCKERFILE')).toBe('dockerfile');
      expect(getMonacoLanguage('MyApp.CSPROJ.USER')).toBe('xml');
    });

    it('resolves multi-dot filenames using the final extension or compound suffix', () => {
      expect(getMonacoLanguage('OrderService.Tests.cs')).toBe('csharp');
      expect(getMonacoLanguage('appsettings.Development.json')).toBe('json');
      expect(getMonacoLanguage('  src/app.ts  ')).toBe('typescript');
    });

    it('falls back to plaintext for empty, unknown, trailing-separator, trailing-dot, dotfile, and prototype-property inputs', () => {
      expect(getMonacoLanguage('')).toBe('plaintext');
      expect(getMonacoLanguage('   ')).toBe('plaintext');
      expect(getMonacoLanguage('README')).toBe('plaintext');
      expect(getMonacoLanguage('foo.unknown')).toBe('plaintext');
      expect(getMonacoLanguage('src/')).toBe('plaintext');
      expect(getMonacoLanguage('src\\')).toBe('plaintext');
      expect(getMonacoLanguage('file.')).toBe('plaintext');
      expect(getMonacoLanguage('.unknown')).toBe('plaintext');
      expect(getMonacoLanguage('foo.toString')).toBe('plaintext');
      expect(getMonacoLanguage('constructor')).toBe('plaintext');
      expect(getMonacoLanguage('__proto__')).toBe('plaintext');
      expect(getMonacoLanguage('hasOwnProperty')).toBe('plaintext');
    });
  });
});
