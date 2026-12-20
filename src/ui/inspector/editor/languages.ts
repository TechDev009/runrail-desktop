import { StreamLanguage } from "@codemirror/language"
import type { Extension } from "@codemirror/state"

const JSON_FILENAMES = new Set(["bun.lock", "flake.lock", "composer.lock", "package-lock.json", ".eslintrc", ".prettierrc", ".babelrc", ".swcrc", "tsconfig.json", "jsconfig.json"])
const TOML_FILENAMES = new Set(["cargo.lock", "poetry.lock", "uv.lock", "pipfile.lock", "pipfile"])
const SHELL_FILENAMES = new Set([
  "makefile",
  "gnumakefile",
  "justfile",
  "procfile",
  ".bashrc",
  ".zshrc",
  ".bash_profile",
  ".zprofile",
  ".profile",
  ".env",
  ".gitignore",
  ".gitattributes",
  ".dockerignore",
  ".eslintignore",
  ".prettierignore",
])
const RUBY_FILENAMES = new Set(["gemfile", "rakefile", "fastfile", "vagrantfile", "brewfile", "podfile", "appfile", "matchfile"])

/** The language for a file name; nothing for one the editor does not know. */
export async function languageFor(path: string): Promise<Extension> {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase()
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : ""

  if (JSON_FILENAMES.has(name)) return (await import("@codemirror/lang-json")).json()
  if (TOML_FILENAMES.has(name)) return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/toml")).toml)
  if (name === "dockerfile" || name.startsWith("dockerfile.") || name === "containerfile" || ext === "dockerfile") {
    return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/dockerfile")).dockerFile)
  }
  if (name === "cmakelists.txt" || ext === "cmake") {
    return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/cmake")).cmake)
  }
  if (name === "nginx.conf" || ext === "nginx") {
    return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/nginx")).nginx)
  }
  if (RUBY_FILENAMES.has(name)) {
    return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/ruby")).ruby)
  }
  if (name === "go.mod" || name === "go.sum") {
    return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/go")).go)
  }
  if (name === "yarn.lock") {
    return (await import("@codemirror/lang-yaml")).yaml()
  }
  if (SHELL_FILENAMES.has(name) || name.startsWith(".env.")) {
    return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/shell")).shell)
  }
  if (name === ".gitconfig" || name === ".editorconfig" || name === ".npmrc") {
    return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/properties")).properties)
  }

  switch (ext) {
    case "ts":
    case "tsx":
    case "mts":
    case "cts":
      return (await import("@codemirror/lang-javascript")).javascript({ typescript: true, jsx: ext === "tsx" })
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
      return (await import("@codemirror/lang-javascript")).javascript({ jsx: ext === "jsx" })
    case "json":
    case "jsonc":
    case "json5":
    case "webmanifest":
      return (await import("@codemirror/lang-json")).json()
    case "md":
    case "mdx":
    case "markdown":
      return (await import("@codemirror/lang-markdown")).markdown()
    case "css":
    case "scss":
    case "less":
      return (await import("@codemirror/lang-css")).css()
    case "sass":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/sass")).sass)
    case "styl":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/stylus")).stylus)
    case "html":
    case "htm":
    case "svg":
    case "xml":
    case "plist":
    case "xsl":
    case "xslt":
    case "vue":
    case "svelte":
    case "astro":
      return (await import("@codemirror/lang-html")).html()
    case "py":
    case "pyi":
    case "pyw":
      return (await import("@codemirror/lang-python")).python()
    case "rs":
      return (await import("@codemirror/lang-rust")).rust()
    case "yml":
    case "yaml":
      return (await import("@codemirror/lang-yaml")).yaml()
    case "toml":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/toml")).toml)
    case "sh":
    case "bash":
    case "zsh":
    case "fish":
    case "ksh":
    case "mk":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/shell")).shell)
    case "ini":
    case "cfg":
    case "conf":
    case "properties":
    case "env":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/properties")).properties)
    case "diff":
    case "patch":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/diff")).diff)
    case "go":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/go")).go)
    case "c":
    case "h":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clike")).c)
    case "cc":
    case "cpp":
    case "cxx":
    case "hh":
    case "hpp":
    case "hxx":
    case "inl":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clike")).cpp)
    case "m":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clike")).objectiveC)
    case "mm":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clike")).objectiveCpp)
    case "glsl":
    case "vert":
    case "frag":
    case "comp":
    case "hlsl":
    case "metal":
    case "wgsl":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clike")).shader)
    case "java":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clike")).java)
    case "kt":
    case "kts":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clike")).kotlin)
    case "scala":
    case "sc":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clike")).scala)
    case "cs":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clike")).csharp)
    case "dart":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clike")).dart)
    case "swift":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/swift")).swift)
    case "rb":
    case "rake":
    case "gemspec":
    case "podspec":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/ruby")).ruby)
    case "sql":
    case "ddl":
    case "dml":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/sql")).standardSQL)
    case "psql":
    case "pgsql":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/sql")).pgSQL)
    case "mysql":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/sql")).mySQL)
    case "sqlite":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/sql")).sqlite)
    case "proto":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/protobuf")).protobuf)
    case "lua":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/lua")).lua)
    case "pl":
    case "pm":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/perl")).perl)
    case "r":
    case "rmd":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/r")).r)
    case "ps1":
    case "psm1":
    case "psd1":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/powershell")).powerShell)
    case "groovy":
    case "gradle":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/groovy")).groovy)
    case "hs":
    case "lhs":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/haskell")).haskell)
    case "clj":
    case "cljs":
    case "cljc":
    case "edn":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clojure")).clojure)
    case "erl":
    case "hrl":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/erlang")).erlang)
    case "elm":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/elm")).elm)
    case "ml":
    case "mli":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/mllike")).oCaml)
    case "fs":
    case "fsi":
    case "fsx":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/mllike")).fSharp)
    case "sml":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/mllike")).sml)
    case "jl":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/julia")).julia)
    case "cr":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/crystal")).crystal)
    case "d":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/d")).d)
    case "hx":
    case "hxml":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/haxe")).haxe)
    case "coffee":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/coffeescript")).coffeeScript)
    case "jinja":
    case "jinja2":
    case "j2":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/jinja2")).jinja2)
    case "pug":
    case "jade":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/pug")).pug)
    case "wat":
    case "wast":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/wast")).wast)
    case "v":
    case "sv":
    case "vh":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/verilog")).verilog)
    case "vhd":
    case "vhdl":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/vhdl")).vhdl)
    case "f":
    case "f90":
    case "f95":
    case "for":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/fortran")).fortran)
    case "pas":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/pascal")).pascal)
    case "scm":
    case "ss":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/scheme")).scheme)
    case "lisp":
    case "cl":
    case "el":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/commonlisp")).commonLisp)
    case "http":
    case "rest":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/http")).http)
    case "sparql":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/sparql")).sparql)
    case "ttl":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/turtle")).turtle)
    case "cypher":
    case "cyp":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/cypher")).cypher)
    case "feature":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/gherkin")).gherkin)
    case "pp":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/puppet")).puppet)
    default:
      return []
  }
}
