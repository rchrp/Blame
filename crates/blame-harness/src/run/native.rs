//! The checks of projects that are not described by package scripts: what
//! each ecosystem's own tools build, lint and test, found from its manifests.
//!
//! A task names its canonical command and, for a literal command typed in a
//! shell, the spellings that run the whole check: other heads (`pytest` for
//! `python3 -m pytest`) and flags that narrow nothing (`--locked`). A
//! package selection or a test filter is never one of them.

use super::catalog::{Task, task_id, task_kind};
use crate::json::Json;
use crate::obj;
use crate::text::js_trim;
use regex::Regex;
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::LazyLock;

const MAXIMUM_DIRECTORIES: usize = 200;
const MAXIMUM_TASKS: usize = 200;
const MAXIMUM_SCRIPTS: usize = 40;

/// One check of a directory's project.
struct Check<'a> {
    label: String,
    kind: &'a str,
    argv: Vec<String>,
    /// Other command prefixes that run the same check.
    heads: Vec<String>,
    /// Words after a head without which the command runs less than the check.
    required: Vec<String>,
    /// Words that narrow nothing.
    optional: Vec<&'a str>,
    /// Directories of the member packages this check covers too.
    spans: Vec<String>,
    /// The tool itself runs, not a script of the project's.
    direct: bool,
}

fn words(line: &str) -> Vec<String> {
    line.split_whitespace().map(str::to_string).collect()
}

/// A check run as `head` followed by `required`.
fn check<'a>(label: &str, kind: &'a str, head: &str, required: &str) -> Check<'a> {
    let mut argv = words(head);
    argv.extend(words(required));
    Check {
        label: label.to_string(),
        kind,
        argv,
        heads: vec![head.to_string()],
        required: words(required),
        optional: Vec::new(),
        spans: Vec::new(),
        direct: true,
    }
}

impl<'a> Check<'a> {
    fn also(mut self, heads: &[&str]) -> Self {
        self.heads.extend(heads.iter().map(|head| head.to_string()));
        self
    }

    fn allowing(mut self, optional: &[&'a str]) -> Self {
        self.optional.extend(optional);
        self
    }

    /// A script the project wrote, which may hide a failure.
    fn scripted(mut self) -> Self {
        self.direct = false;
        self
    }

    fn spanning(mut self, members: &[String]) -> Self {
        self.spans = members.to_vec();
        self
    }

    fn task(self, directory: &str) -> Task {
        let list = |items: Vec<String>| Json::Arr(items.into_iter().map(Json::from).collect());
        let id = if directory == "." {
            self.label.clone()
        } else {
            format!("{directory}:{}", self.label)
        };
        let task = obj! {
            "task_id" => id,
            "kind" => self.kind,
            "command" => self.argv.join(" "),
            "cwd" => directory,
            "invocation" => obj! { "executable" => self.argv[0].as_str(), "args" => list(self.argv[1..].to_vec()), "cwd" => directory },
            "dependencyPolicy" => "optional",
            "requiresNetwork" => false,
            "supportsFileSelection" => false,
            "direct" => self.direct,
            "heads" => list(self.heads),
            "required" => list(self.required),
            "optional" => list(self.optional.iter().map(|word| word.to_string()).collect()),
        };
        task.with_opt("spans", (!self.spans.is_empty()).then(|| list(self.spans)))
    }
}

/// The files of one directory that holds a manifest, and its content readers.
struct Directory<'a> {
    root: &'a str,
    path: String,
    names: &'a [&'a str],
    files: &'a [String],
}

impl Directory<'_> {
    fn has(&self, name: &str) -> bool {
        self.names.contains(&name)
    }

    fn read(&self, name: &str) -> String {
        std::fs::read(Path::new(self.root).join(&self.path).join(name))
            .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
            .unwrap_or_default()
    }

    fn holds_directory(&self, name: &str) -> bool {
        let prefix = if self.path == "." {
            format!("{name}/")
        } else {
            format!("{}/{name}/", self.path)
        };
        self.files.iter().any(|file| file.starts_with(&prefix))
    }
}

fn below(path: &str, parent: &str) -> bool {
    path != parent && (parent == "." || path.starts_with(&format!("{parent}/")))
}

/// Whether a workspace glob (`crates/*`, `apps/**`) names this directory,
/// both relative to the workspace.
pub fn names_directory(pattern: &str, directory: &str) -> bool {
    fn parts(pattern: &[&str], path: &[&str]) -> bool {
        match pattern.split_first() {
            None => path.is_empty(),
            Some((&"**", rest)) => (0..=path.len()).any(|skip| parts(rest, &path[skip..])),
            Some((&first, rest)) => path
                .split_first()
                .is_some_and(|(name, tail)| (first == "*" || first == *name) && parts(rest, tail)),
        }
    }
    let pattern = pattern.trim_start_matches("./").trim_end_matches('/');
    parts(
        &pattern.split('/').collect::<Vec<_>>(),
        &directory.split('/').collect::<Vec<_>>(),
    )
}

/// `parent/child`, with `.` and `..` resolved.
fn join(parent: &str, child: &str) -> String {
    let mut parts: Vec<&str> = parent.split('/').filter(|part| *part != ".").collect();
    for part in child.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            name => parts.push(name),
        }
    }
    parts.join("/")
}

/// The directories under `parent` holding one of these files, relative to it.
fn nested<'a>(parent: &str, names: &BTreeMap<&'a str, Vec<&str>>, files: &[&str]) -> Vec<&'a str> {
    names
        .iter()
        .filter(|(directory, held)| {
            below(directory, parent) && held.iter().any(|name| files.contains(name))
        })
        .map(|(directory, _)| {
            if parent == "." {
                *directory
            } else {
                &directory[parent.len() + 1..]
            }
        })
        .collect()
}

static CARGO_MEMBERS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?ms)^\s*members\s*=\s*\[(.*?)\]").expect("pattern"));
static MAVEN_MODULE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"<module>\s*([^<\s]+)\s*</module>").expect("pattern"));
static SOLUTION_PROJECT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#""([^"]+\.csproj)""#).expect("pattern"));
static CARGO_WORKSPACE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?m)^\s*\[workspace[\].]").expect("pattern"));
static CARGO_PACKAGE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?m)^\s*\[package\]").expect("pattern"));
static CARGO_DEFAULT_MEMBERS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?m)^\s*default-members\s*=").expect("pattern"));
static CARGO_EXCLUDE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?ms)^\s*exclude\s*=\s*\[(.*?)\]").expect("pattern"));
static QUOTED: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"["']([^"']+)["']"#).expect("pattern"));
static PYTEST_SETUP: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?m)^\s*\[tool:pytest\]\s*$").expect("pattern"));
static PYTEST_PYPROJECT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?m)^\s*\[tool\.pytest(?:\.ini_options)?\]\s*$").expect("pattern")
});
static RUFF_PYPROJECT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?m)^\s*\[tool\.ruff[\].]").expect("pattern"));
static MAKE_TARGET: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?m)^(test|check|build|lint)[ \t]*:(?:[^=]|$)").expect("pattern")
});

const CARGO_FLAGS: [&str; 7] = [
    "--all-features",
    "--locked",
    "--offline",
    "--release",
    "--quiet",
    "-q",
    "--no-fail-fast",
];

/// The member crates a workspace's own commands run: those it lists, less
/// those it excludes and those that are a workspace of their own.
fn cargo_members(directory: &Directory, names: &BTreeMap<&str, Vec<&str>>) -> Vec<String> {
    let manifest = directory.read("Cargo.toml");
    let listed = |pattern: &Regex| -> Vec<String> {
        pattern
            .captures(&manifest)
            .map(|found| {
                QUOTED
                    .captures_iter(&found[1])
                    .map(|entry| entry[1].to_string())
                    .collect()
            })
            .unwrap_or_default()
    };
    let (members, excluded) = (listed(&CARGO_MEMBERS), listed(&CARGO_EXCLUDE));
    nested(&directory.path, names, &["Cargo.toml"])
        .into_iter()
        .filter(|member| members.iter().any(|glob| names_directory(glob, member)))
        .filter(|member| !excluded.iter().any(|glob| names_directory(glob, member)))
        .map(|member| join(&directory.path, member))
        .filter(|member| {
            let own = std::fs::read(Path::new(directory.root).join(member).join("Cargo.toml"))
                .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
                .unwrap_or_default();
            !CARGO_WORKSPACE.is_match(&own)
        })
        .collect()
}

/// `cargo test|build|clippy`. A workspace's root runs every member; member
/// crates keep their own test task only.
fn cargo(directory: &Directory, member: bool, members: &[String]) -> Vec<Check<'static>> {
    let manifest = directory.read("Cargo.toml");
    let workspace = CARGO_WORKSPACE.is_match(&manifest);
    // A virtual workspace runs every member without being asked to.
    let implicit = workspace
        && !CARGO_PACKAGE.is_match(&manifest)
        && !CARGO_DEFAULT_MEMBERS.is_match(&manifest);
    let all = if workspace { "--workspace" } else { "" };
    let one = |label: &str, kind: &'static str, head: &str, targets: &str| {
        let mut item = check(label, kind, head, &format!("{all} {targets}"))
            .allowing(&CARGO_FLAGS)
            .allowing(&["--workspace", "--all-targets"]);
        // A build or a lint that leaves the tests out proves nothing of them.
        item.required = words(targets);
        // Only a root package beside members needs to be asked for them.
        if workspace && !implicit {
            item.required.push("--workspace".into());
        }
        item.spanning(members)
    };
    let test = one("cargo:test", "test", "cargo test", "");
    if member {
        return vec![test];
    }
    let mut build = one("cargo:build", "build", "cargo build", "--all-targets");
    build.heads.push("cargo check".into());
    let clippy = one("cargo:clippy", "lint", "cargo clippy", "--all-targets")
        .allowing(&["--", "-D", "warnings"]);
    vec![test, build, clippy]
}

fn go() -> Vec<Check<'static>> {
    let flags = ["-v", "-race", "-count=1", "-cover", "-mod=readonly"];
    vec![
        check("go:test", "test", "go test", "./...").allowing(&flags),
        // No `go build`: it leaves the test files uncompiled, `go vet` does not.
        check("go:vet", "lint", "go vet", "./...").allowing(&flags),
    ]
}

fn python(directory: &Directory) -> Vec<Check<'static>> {
    let pyproject = directory.read("pyproject.toml");
    // The project's own environment, as its lockfile or its folder says.
    let local = Path::new(directory.root)
        .join(&directory.path)
        .join(".venv/bin/python")
        .exists();
    let runner = if directory.has("uv.lock") {
        "uv run "
    } else if directory.has("poetry.lock") {
        "poetry run "
    } else if directory.has("pdm.lock") {
        "pdm run "
    } else {
        ""
    };
    let mut checks = Vec::new();
    let prefix = if directory.path == "." {
        String::new()
    } else {
        format!("{}/", directory.path)
    };
    let tests: Vec<&str> = directory
        .files
        .iter()
        .filter_map(|file| file.strip_prefix(&prefix))
        .filter(|file| {
            let name = crate::pathx::basename(file);
            name.ends_with(".py") && (name.starts_with("test_") || name.ends_with("_test.py"))
        })
        .collect();
    let configured = directory.has("pytest.ini")
        || PYTEST_PYPROJECT.is_match(&pyproject)
        || (directory.has("setup.cfg") && PYTEST_SETUP.is_match(&directory.read("setup.cfg")));
    // Without a section of its own: test files, and pytest named somewhere.
    let named = directory.has("conftest.py")
        || tests.iter().any(|file| file.starts_with("tests/"))
            && directory
                .files
                .contains(&format!("{prefix}tests/conftest.py"))
        || ["requirements.txt", "requirements-dev.txt", "pyproject.toml"]
            .iter()
            .any(|name| directory.has(name) && directory.read(name).contains("pytest"));
    if configured || (named && !tests.is_empty()) {
        let head = if !runner.is_empty() {
            format!("{runner}pytest")
        } else if local {
            ".venv/bin/python -m pytest".to_string()
        } else {
            "python3 -m pytest".to_string()
        };
        let mut pytest = check("python3:test", "test", &head, "")
            .also(&[
                "python3 -m pytest",
                "python -m pytest",
                "pytest",
                ".venv/bin/pytest",
                ".venv/bin/python -m pytest",
                "uv run pytest",
                "poetry run pytest",
                "pdm run pytest",
                "hatch run pytest",
            ])
            .allowing(&[
                "-q",
                "-v",
                "-vv",
                "-ra",
                "-rA",
                "-x",
                "--exitfirst",
                "--tb=short",
                "--tb=long",
                "--tb=no",
                "--strict-markers",
                "--no-header",
            ]);
        // Naming the folder that holds every test narrows nothing.
        if !tests.is_empty() && tests.iter().all(|file| file.starts_with("tests/")) {
            pytest = pytest.allowing(&["tests", "tests/"]);
        }
        checks.push(pytest);
    }
    if directory.has("ruff.toml")
        || directory.has(".ruff.toml")
        || RUFF_PYPROJECT.is_match(&pyproject)
    {
        checks.push(
            check("ruff:check", "lint", &format!("{runner}ruff check"), "")
                .also(&["ruff check", "uv run ruff check", "poetry run ruff check"])
                .allowing(&["."]),
        );
    }
    if directory.has("manage.py") {
        checks.push(
            check(
                "django:test",
                "test",
                &format!("{runner}python3 manage.py test"),
                "",
            )
            .also(&["python3 manage.py test", "python manage.py test"])
            // It passes with no test found: its report must count them.
            .scripted(),
        );
    }
    checks
}

const MAVEN_FLAGS: [&str; 7] = [
    "-q",
    "-B",
    "-e",
    "-o",
    "-ntp",
    "--batch-mode",
    "--no-transfer-progress",
];

/// The modules a pom lists, and theirs.
fn maven_members(root: &str, directory: &str, depth: usize) -> Vec<String> {
    let pom = std::fs::read(Path::new(root).join(directory).join("pom.xml"))
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .unwrap_or_default();
    let mut members = Vec::new();
    for found in MAVEN_MODULE.captures_iter(&pom).take(MAXIMUM_DIRECTORIES) {
        let member = join(directory, &found[1]);
        if depth > 0 {
            members.extend(maven_members(root, &member, depth - 1));
        }
        members.push(member);
    }
    members
}

fn maven(directory: &Directory, member: bool, members: &[String]) -> Vec<Check<'static>> {
    let wrapper = directory.has("mvnw");
    let program = if wrapper { "./mvnw" } else { "mvn" };
    let one = |label: &str, kind: &'static str, goal: &str| {
        check(label, kind, &format!("{program} -f pom.xml"), goal)
            .also(&["mvn", "./mvnw", "mvn -f pom.xml", "./mvnw -f pom.xml"])
            .allowing(&MAVEN_FLAGS)
            .spanning(members)
    };
    let test = one("maven:test", "test", "test");
    if member {
        return vec![test];
    }
    vec![test, one("maven:build", "build", "test-compile")]
}

fn gradle(directory: &Directory, members: &[String]) -> Vec<Check<'static>> {
    let program = if directory.has("gradlew") {
        "./gradlew"
    } else {
        "gradle"
    };
    let one = |label: &str, kind: &'static str, goal: &str| {
        check(label, kind, &format!("{program} {goal}"), "")
            .also(&[&format!("gradle {goal}"), &format!("./gradlew {goal}")])
            .allowing(&[
                "-q",
                "--quiet",
                "--no-daemon",
                "--console=plain",
                "--stacktrace",
                "--info",
            ])
            .spanning(members)
    };
    vec![
        one("gradle:test", "test", "test"),
        one("gradle:build", "build", "build"),
        one("gradle:check", "build", "check"),
    ]
}

const DOTNET_FLAGS: [&str; 4] = ["--nologo", "--no-restore", "-warnaserror", "--tl:off"];

/// A solution covers its projects; without one, each project is its own.
fn dotnet<'a>(directory: &Directory<'a>, solution_above: bool) -> Vec<Check<'a>> {
    let projects: Vec<&&str> = directory
        .names
        .iter()
        .filter(|name| name.ends_with(".csproj"))
        .collect();
    let solution = directory
        .names
        .iter()
        .find(|name| name.ends_with(".sln") || name.ends_with(".slnx"));
    if let Some(solution) = solution {
        let members: Vec<String> = SOLUTION_PROJECT
            .captures_iter(&directory.read(solution))
            .map(|found| join(&directory.path, &found[1].replace('\\', "/")))
            .filter_map(|project| {
                project
                    .rsplit_once('/')
                    .map(|(directory, _)| directory.to_string())
            })
            .collect();
        // Named, so a project file beside the solution is not ambiguous.
        let one = |label: &str, kind: &'static str, head: &str| {
            let mut item = check(label, kind, head, solution)
                .allowing(&DOTNET_FLAGS)
                .spanning(&members);
            item.required = Vec::new();
            item.optional.push(solution);
            item
        };
        return vec![
            one("dotnet:test", "test", "dotnet test"),
            one("dotnet:build", "build", "dotnet build"),
        ];
    }
    let mut checks = Vec::new();
    for name in &projects {
        checks.push(
            check(&format!("{name}:test"), "test", "dotnet test", name).allowing(&DOTNET_FLAGS),
        );
        if !solution_above {
            checks.push(
                check(&format!("{name}:build"), "build", "dotnet build", name)
                    .allowing(&DOTNET_FLAGS),
            );
        }
    }
    checks
}

fn ruby(directory: &Directory) -> Vec<Check<'static>> {
    let mut checks = Vec::new();
    if directory.holds_directory("spec") {
        checks.push(
            check("ruby:rspec", "test", "bundle exec rspec", "")
                .also(&["rspec", "bin/rspec"])
                .scripted(),
        );
    }
    if directory.holds_directory("test") {
        if directory.holds_directory("bin") && directory.has("config.ru") {
            checks.push(
                check("rails:test", "test", "bin/rails test", "")
                    .also(&["rails test", "bundle exec rails test"])
                    .scripted(),
            );
        } else if directory.has("Rakefile") {
            checks.push(
                check("ruby:test", "test", "bundle exec rake test", "")
                    .also(&["rake test"])
                    .scripted(),
            );
        }
    }
    if directory.has(".rubocop.yml") {
        checks.push(check("ruby:rubocop", "lint", "bundle exec rubocop", "").also(&["rubocop"]));
    }
    checks
}

fn composer(directory: &Directory) -> Vec<Check<'static>> {
    let manifest = Json::parse(&directory.read("composer.json")).unwrap_or(Json::Null);
    let mut checks = Vec::new();
    if let Some(Json::Obj(scripts)) = manifest.get("scripts") {
        for (name, command) in scripts.iter().take(MAXIMUM_SCRIPTS) {
            let kind = task_kind(name, command.as_str().unwrap_or(""));
            if !matches!(kind, "build" | "test" | "typecheck" | "lint")
                || name.split_whitespace().count() != 1
            {
                continue;
            }
            checks.push(
                check(
                    &format!("composer:{name}"),
                    kind,
                    &format!("composer run {name}"),
                    "",
                )
                .also(&[
                    &format!("composer {name}"),
                    &format!("composer run-script {name}"),
                ])
                .scripted(),
            );
        }
    }
    if (directory.has("phpunit.xml") || directory.has("phpunit.xml.dist"))
        && !checks.iter().any(|item| item.kind == "test")
    {
        checks.push(
            check("php:phpunit", "test", "vendor/bin/phpunit", "")
                .also(&["php vendor/bin/phpunit", "composer exec phpunit"])
                .scripted(),
        );
    }
    checks
}

fn make(directory: &Directory) -> Vec<Check<'static>> {
    let name = ["Makefile", "makefile", "GNUmakefile"]
        .into_iter()
        .find(|name| directory.has(name));
    let Some(name) = name else {
        return Vec::new();
    };
    let content = directory.read(name);
    let mut seen: Vec<&str> = Vec::new();
    let mut checks = Vec::new();
    for found in MAKE_TARGET.captures_iter(&content) {
        let target = found.get(1).map_or("", |target| target.as_str());
        if seen.contains(&target) {
            continue;
        }
        seen.push(target);
        let kind = match target {
            "build" => "build",
            "lint" => "lint",
            _ => "test",
        };
        checks.push(
            check(
                &format!("make:{target}"),
                kind,
                &format!("make {target}"),
                "",
            )
            .scripted(),
        );
    }
    checks
}

const MANIFESTS: [&str; 21] = [
    "requirements.txt",
    "requirements-dev.txt",
    "Cargo.toml",
    "go.mod",
    "pyproject.toml",
    "pytest.ini",
    "setup.cfg",
    "ruff.toml",
    ".ruff.toml",
    "manage.py",
    "pom.xml",
    "settings.gradle",
    "settings.gradle.kts",
    "build.gradle",
    "build.gradle.kts",
    "Package.swift",
    "mix.exs",
    "Gemfile",
    "composer.json",
    "deno.json",
    "deno.jsonc",
];
const OTHER_MANIFESTS: [&str; 4] = ["build.zig", "Makefile", "makefile", "GNUmakefile"];

fn is_manifest(name: &str) -> bool {
    MANIFESTS.contains(&name)
        || OTHER_MANIFESTS.contains(&name)
        || name.ends_with(".csproj")
        || name.ends_with(".sln")
        || name.ends_with(".slnx")
}

pub fn native_task_catalog(root: &str, files: &[String]) -> Vec<Task> {
    let mut names: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for path in files {
        let (directory, name) = path.rsplit_once('/').unwrap_or((".", path));
        names.entry(directory).or_default().push(name);
    }
    // Parents come before their children, whatever the names are.
    let mut directories: Vec<&str> = names
        .iter()
        .filter(|(_, files)| files.iter().any(|name| is_manifest(name)))
        .map(|(directory, _)| *directory)
        .collect();
    directories.sort_by_key(|directory| {
        if *directory == "." {
            0
        } else {
            directory.split('/').count()
        }
    });

    let mut cargo_workspaces: Vec<String> = Vec::new();
    let mut maven_modules: Vec<String> = Vec::new();
    let mut gradle_builds: Vec<String> = Vec::new();
    let mut solutions: Vec<String> = Vec::new();
    let mut tasks: Vec<Task> = Vec::new();
    for path in directories.into_iter().take(MAXIMUM_DIRECTORIES) {
        let directory = Directory {
            root,
            path: path.to_string(),
            names: &names[path],
            files,
        };
        let inside = |parents: &[String]| parents.iter().any(|parent| below(path, parent));
        let mut checks: Vec<Check> = Vec::new();
        if directory.has("Cargo.toml") {
            let member = inside(&cargo_workspaces);
            if !member && CARGO_WORKSPACE.is_match(&directory.read("Cargo.toml")) {
                cargo_workspaces.push(path.to_string());
            }
            let members = cargo_members(&directory, &names);
            checks.extend(cargo(&directory, member, &members));
        }
        if directory.has("go.mod") {
            checks.extend(go());
        }
        checks.extend(python(&directory));
        if directory.has("pom.xml") {
            let member = inside(&maven_modules);
            if !member && directory.read("pom.xml").contains("<modules>") {
                maven_modules.push(path.to_string());
            }
            let members = maven_members(root, path, 3);
            checks.extend(maven(&directory, member, &members));
        }
        if [
            "settings.gradle",
            "settings.gradle.kts",
            "build.gradle",
            "build.gradle.kts",
        ]
        .iter()
        .any(|name| directory.has(name))
            && !inside(&gradle_builds)
        {
            gradle_builds.push(path.to_string());
            let members: Vec<String> = nested(path, &names, &["build.gradle", "build.gradle.kts"])
                .into_iter()
                .map(|member| join(path, member))
                .filter(|member| {
                    !names[member.as_str()]
                        .iter()
                        .any(|name| name.starts_with("settings.gradle"))
                })
                .collect();
            checks.extend(gradle(&directory, &members));
        }
        checks.extend(dotnet(&directory, inside(&solutions)));
        if directory
            .names
            .iter()
            .any(|name| name.ends_with(".sln") || name.ends_with(".slnx"))
        {
            solutions.push(path.to_string());
        }
        if directory.has("Package.swift") {
            checks.push(check("swift:test", "test", "swift test", ""));
            checks.push(check(
                "swift:build",
                "build",
                "swift build",
                "--build-tests",
            ));
        }
        if directory.has("mix.exs") {
            checks.push(check("mix:test", "test", "mix test", ""));
        }
        if directory.has("Gemfile") {
            checks.extend(ruby(&directory));
        }
        if directory.has("composer.json") {
            checks.extend(composer(&directory));
        }
        if directory.has("deno.json") || directory.has("deno.jsonc") {
            let flags = ["-A", "--allow-all"];
            checks.push(check("deno:test", "test", "deno test", "").allowing(&flags));
            checks.push(check("deno:lint", "lint", "deno lint", ""));
        }
        if directory.has("build.zig") {
            checks.push(check("zig:test", "test", "zig build test", ""));
        }
        checks.extend(make(&directory));
        for item in checks {
            let task = item.task(path);
            if !tasks.iter().any(|known| task_id(known) == task_id(&task)) {
                tasks.push(task);
            }
        }
    }
    tasks.truncate(MAXIMUM_TASKS);
    tasks
}

/// Variables that change how a check reports, never what it runs.
const REPORTING_VARIABLES: [&str; 8] = [
    "CI",
    "RUST_BACKTRACE",
    "CARGO_TERM_COLOR",
    "FORCE_COLOR",
    "NO_COLOR",
    "RAILS_ENV",
    "MIX_ENV",
    "PYTHONUNBUFFERED",
];
static ASSIGNMENT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^([A-Z_][A-Z0-9_]*)=[A-Za-z0-9_.-]*[ \t]+").expect("pattern"));
/// Output shortening: commands run with pipefail, so the status stays theirs.
static SHORTENED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"[ \t]*(?:2>&1)?[ \t]*(?:\|[ \t]*tail(?:[ \t]+-n)?[ \t]+-?[0-9]+)?$")
        .expect("pattern")
});
static PLAIN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[A-Za-z0-9_@%+=:,./-]+$").expect("pattern"));

/// A literal command without what changes nothing it checks.
pub fn bare_command(command: &str) -> &str {
    let mut rest = js_trim(command);
    while let Some(found) = ASSIGNMENT.captures(rest) {
        if !REPORTING_VARIABLES.contains(&&found[1]) {
            break;
        }
        rest = &rest[found[0].len()..];
    }
    // cmd.exe has no pipefail: a pipe there would hide the status.
    if cfg!(windows) {
        return rest;
    }
    let end = SHORTENED
        .find(rest)
        .map_or(rest.len(), |found| found.start());
    &rest[..end]
}

/// Whether the literal command runs the whole of this native task. A task
/// without heads (a package script) is never one.
pub fn runs_task(task: &Task, command: &str) -> bool {
    let list = |key: &str| -> Vec<&str> {
        task.get(key)
            .and_then(Json::as_array)
            .map(|items| items.iter().filter_map(Json::as_str).collect())
            .unwrap_or_default()
    };
    let given: Vec<&str> = bare_command(command).split_whitespace().collect();
    if given.iter().any(|word| !PLAIN.is_match(word)) {
        return false;
    }
    let (required, optional) = (list("required"), list("optional"));
    list("heads").iter().any(|head| {
        let head: Vec<&str> = head.split_whitespace().collect();
        given.len() >= head.len()
            && given[..head.len()] == head[..]
            && required
                .iter()
                .all(|word| given[head.len()..].contains(word))
            && given[head.len()..]
                .iter()
                .all(|word| required.contains(word) || optional.contains(word))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::run::output::{Spans, validation_scope_paths};

    fn catalog(name: &str, files: &[(&str, &str)]) -> Vec<Task> {
        let root = std::env::temp_dir().join(format!("blame-native-{name}-{}", std::process::id()));
        for (path, content) in files {
            let path = root.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, content).unwrap();
        }
        let paths: Vec<String> = files.iter().map(|(path, _)| path.to_string()).collect();
        let tasks = native_task_catalog(&root.to_string_lossy(), &paths);
        std::fs::remove_dir_all(root).unwrap();
        tasks
    }

    fn task<'a>(tasks: &'a [Task], id: &str) -> &'a Task {
        tasks
            .iter()
            .find(|task| task_id(task) == id)
            .unwrap_or_else(|| panic!("no task {id}"))
    }

    fn command(task: &Task) -> &str {
        task.get("command").and_then(Json::as_str).unwrap()
    }

    #[test]
    fn a_cargo_workspace_check_covers_its_members() {
        let files = [
            (
                "Cargo.toml",
                "[workspace]\nmembers = [\"crates/*\"]\nexclude = [\"vendor\"]\n",
            ),
            ("crates/core/Cargo.toml", "[package]\nname = \"core\"\n"),
            ("vendor/Cargo.toml", "[package]\nname = \"vendor\"\n"),
            (
                "fuzz/Cargo.toml",
                "[package]\nname = \"fuzz\"\n[workspace]\n",
            ),
        ];
        let tasks = catalog("workspace", &files);
        let test = task(&tasks, "cargo:test");
        assert_eq!(command(test), "cargo test --workspace");
        assert!(runs_task(test, "cargo test"));
        assert!(runs_task(test, "cargo test --workspace --locked"));
        assert!(runs_task(
            test,
            "RUST_BACKTRACE=1 cargo test 2>&1 | tail -40"
        ));
        for narrowed in [
            "cargo test -p core",
            "cargo test density",
            "cargo test -- --skip slow",
            "cargo test || true",
            "cargo test; echo done",
            "RUSTFLAGS=--cap-lints=allow cargo test",
        ] {
            assert!(!runs_task(test, narrowed), "{narrowed}");
        }
        let clippy = task(&tasks, "cargo:clippy");
        assert!(runs_task(
            clippy,
            "cargo clippy --workspace --all-targets -- -D warnings"
        ));
        // A build that leaves the tests out proves nothing of them.
        let build = task(&tasks, "cargo:build");
        assert!(runs_task(build, "cargo check --all-targets"));
        assert!(!runs_task(build, "cargo check"));
        // A member keeps its test; the root alone builds and lints.
        assert!(
            tasks
                .iter()
                .any(|task| task_id(task) == "crates/core:cargo:test")
        );
        assert!(
            !tasks
                .iter()
                .any(|task| task_id(task) == "crates/core:cargo:build")
        );

        let paths: Vec<String> = files.iter().map(|(path, _)| path.to_string()).collect();
        let changed = vec![
            "README.md".to_string(),
            "crates/core/src/lib.rs".to_string(),
            "fuzz/src/lib.rs".to_string(),
            "vendor/src/lib.rs".to_string(),
        ];
        assert_eq!(
            validation_scope_paths(&changed, &paths, ".", &Spans::of([test])),
            ["README.md", "crates/core/src/lib.rs"]
        );
    }

    #[test]
    fn a_root_package_beside_members_must_ask_for_them() {
        let tasks = catalog(
            "root-package",
            &[(
                "Cargo.toml",
                "[package]\nname = \"app\"\n[workspace]\nmembers = [\"a\"]\n",
            )],
        );
        let test = task(&tasks, "cargo:test");
        assert!(runs_task(test, "cargo test --workspace"));
        assert!(!runs_task(test, "cargo test"));
    }

    #[test]
    fn each_ecosystem_declares_its_checks() {
        let tasks = catalog(
            "ecosystems",
            &[
                ("api/uv.lock", ""),
                (
                    "api/pyproject.toml",
                    "[tool.pytest.ini_options]\n[tool.ruff]\n",
                ),
                ("android/gradlew", ""),
                ("android/settings.gradle.kts", ""),
                ("android/app/build.gradle.kts", ""),
                ("dotnet/App.sln", ""),
                ("dotnet/src/App.csproj", ""),
                ("elixir/mix.exs", ""),
                (
                    "php/composer.json",
                    "{\"scripts\":{\"test\":\"phpunit\",\"post-install-cmd\":\"x\"}}",
                ),
                ("ruby/Gemfile", ""),
                ("ruby/spec/a_spec.rb", ""),
                ("swift/Package.swift", ""),
                ("deno/deno.json", "{}"),
                (
                    "c/Makefile",
                    "CFLAGS := -O2\nbuild:\n\tcc main.c\ncheck: build\n\t./a.out\n",
                ),
            ],
        );
        let mut ids: Vec<&str> = tasks.iter().map(task_id).collect();
        ids.sort_unstable();
        assert_eq!(
            ids,
            [
                "android:gradle:build",
                "android:gradle:check",
                "android:gradle:test",
                "api:python3:test",
                "api:ruff:check",
                "c:make:build",
                "c:make:check",
                "deno:deno:lint",
                "deno:deno:test",
                "dotnet/src:App.csproj:test",
                "dotnet:dotnet:build",
                "dotnet:dotnet:test",
                "elixir:mix:test",
                "php:composer:test",
                "ruby:ruby:rspec",
                "swift:swift:build",
                "swift:swift:test",
            ]
        );
        // pytest named by the requirements, with tests to run: no section.
        let plain = catalog(
            "requirements",
            &[("requirements.txt", "pytest\n"), ("tests/test_a.py", "")],
        );
        assert!(runs_task(task(&plain, "python3:test"), "pytest tests/"));
        assert!(catalog("no-tests", &[("requirements.txt", "pytest\n")]).is_empty());
        let pytest = task(&tasks, "api:python3:test");
        assert_eq!(command(pytest), "uv run pytest");
        assert!(runs_task(pytest, "pytest -q"));
        assert!(!runs_task(pytest, "pytest tests/test_one.py"));
        assert!(!runs_task(pytest, "pytest -k name"));
        // A script of the project's is not the tool itself.
        for (id, direct) in [
            ("api:python3:test", true),
            ("c:make:check", false),
            ("php:composer:test", false),
        ] {
            assert_eq!(
                task(&tasks, id).get("direct"),
                Some(&Json::Bool(direct)),
                "{id}"
            );
        }
    }
}
