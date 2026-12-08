//! Command output as results show it (`light-diagnostic.ts`,
//! `validation-output.ts`, `validation-scope.ts`).

use crate::json::Json;
use crate::obj;
use crate::text::{utf16_len, utf16_prefix};
use std::borrow::Cow;
use std::fs;
use std::path::Path;

/// The last `units` UTF-16 units of `value` (`value.slice(-units)`).
pub fn utf16_suffix(value: &str, units: usize) -> &str {
    let total = utf16_len(value);
    if units >= total {
        return value;
    }
    let skip = total - units;
    let mut used = 0;
    for (index, character) in value.char_indices() {
        if used >= skip {
            return &value[index..];
        }
        used += character.len_utf16();
    }
    ""
}

/// Long output keeps its start and its end around a marker.
pub fn bounded_diagnostic(value: &str, fallback: &str, maximum: usize) -> String {
    if value.is_empty() {
        return fallback.to_string();
    }
    if utf16_len(value) <= maximum {
        return value.to_string();
    }
    let half = (maximum - 32) / 2;
    format!(
        "{}\n… diagnostic truncated …\n{}",
        utf16_prefix(value, half),
        utf16_suffix(value, half)
    )
}

/// How much of a command's output its result shows whole. Past it, the first
/// and last lines stay around a note of what was left out, and the result
/// points at the run's pages (`fullOutput`). It was 4,000 UTF-16 units, the
/// diagnostic bound, with no measure behind it: a `git log` or `git diff`
/// read was cut in its middle and read again (US-110, 2026-11-25).
pub const COMMAND_OUTPUT_LIMIT: usize = 12_000;

/// The end of the note a cut command output carries (`with_full_output`
/// looks for it).
pub const COMMAND_OUTPUT_OMITTED: &str = "omitted: fullOutput pages the whole output";

/// A command's output as its result shows it: whole up to
/// `COMMAND_OUTPUT_LIMIT`, else its first and last whole lines around a note
/// saying how much was left out.
pub fn command_output(value: &str) -> String {
    if utf16_len(value) <= COMMAND_OUTPUT_LIMIT {
        return value.to_string();
    }
    let half = (COMMAND_OUTPUT_LIMIT - 100) / 2;
    let mut head = utf16_prefix(value, half);
    if let Some(end) = head.rfind('\n') {
        head = &head[..=end];
    }
    let mut tail = utf16_suffix(value, half);
    if let Some(start) = tail.find('\n')
        && start + 1 < tail.len()
    {
        tail = &tail[start + 1..];
    }
    let middle = &value[head.len()..value.len() - tail.len()];
    let lines = middle.matches('\n').count();
    format!(
        "{head}… {lines} lines ({} characters) {COMMAND_OUTPUT_OMITTED} …\n{tail}",
        utf16_len(middle)
    )
}

/// A failed command's output in its `message`: the same bound and cut as a
/// successful one (`command_output`). It was 16,000 units cut mid-line.
pub fn diagnostic(value: &str) -> String {
    command_output(value)
}

/// From this many identical lines in a row, the first stays and a note
/// counts the rest: `yes x | head -c 1000000` filled a result with one line
/// (US-110, 2026-11-26). Blank lines stay as printed.
const REPEATED_LINES: usize = 4;

/// Output with each run of identical lines shown once and counted.
pub fn without_repeats(output: &str) -> Cow<'_, str> {
    let lines: Vec<&str> = output.split_inclusive('\n').collect();
    let repeated = |index: usize| {
        let line = lines[index];
        !line.trim().is_empty()
            && index + REPEATED_LINES <= lines.len()
            && lines[index..index + REPEATED_LINES]
                .iter()
                .all(|other| *other == line)
    };
    if !(0..lines.len()).any(repeated) {
        return Cow::Borrowed(output);
    }
    let mut kept = String::with_capacity(output.len());
    let mut index = 0;
    while index < lines.len() {
        let line = lines[index];
        kept.push_str(line);
        if repeated(index) {
            let run = lines[index..]
                .iter()
                .take_while(|other| **other == line)
                .count();
            if !line.ends_with('\n') {
                kept.push('\n');
            }
            kept.push_str(&format!(
                "[the line above repeats {} more times]\n",
                run - 1
            ));
            index += run;
        } else {
            index += 1;
        }
    }
    Cow::Owned(kept)
}

/// Output without what a terminal would show as garbage (a binary file
/// printed by mistake): each run of such lines becomes one note, and the
/// text around it stays.
pub fn without_binary(output: &str) -> Cow<'_, str> {
    if !output.lines().any(is_binary_line) {
        return Cow::Borrowed(output);
    }
    let mut kept = String::new();
    let mut omitted = 0;
    for line in output.split_inclusive('\n') {
        if is_binary_line(line) {
            omitted += line.len();
            continue;
        }
        if omitted > 0 {
            kept.push_str(&binary_note(omitted));
            omitted = 0;
        }
        kept.push_str(line);
    }
    if omitted > 0 {
        kept.push_str(&binary_note(omitted));
    }
    Cow::Owned(kept)
}

fn binary_note(bytes: usize) -> String {
    format!(
        "[{bytes} bytes of binary output omitted: inspect the file with `file`, `strings` or `od`]\n"
    )
}

/// Undecodable bytes and control characters (not tabs, line ends, backspaces
/// or terminal escapes) make more than a tenth of the line.
fn is_binary_line(line: &str) -> bool {
    let unprintable = line
        .chars()
        .filter(|character| {
            *character == '\u{FFFD}'
                || *character == '\u{7F}'
                || (*character < ' '
                    && !matches!(character, '\t' | '\n' | '\r' | '\u{8}' | '\u{1B}'))
        })
        .count();
    unprintable > 8 && unprintable * 10 > line.chars().count()
}

/// A long validation output goes to `.blame/logs`, the result keeps 900 characters.
pub fn validation_output(root: &str, output: &str) -> Json {
    if utf16_len(output) <= 1_200 {
        return obj! { "output" => output };
    }
    let written = (|| -> std::io::Result<String> {
        let mut directory = Path::new(root).to_path_buf();
        for segment in [".blame", "logs"] {
            directory = directory.join(segment);
            match fs::create_dir(&directory) {
                Err(error) if error.kind() != std::io::ErrorKind::AlreadyExists => {
                    return Err(error);
                }
                _ => {}
            }
            let metadata = fs::symlink_metadata(&directory)?;
            if !metadata.is_dir() {
                return Err(std::io::Error::other(
                    "Validation log directory is not a regular directory.",
                ));
            }
        }
        let name = format!("validation-{}.log", uuid());
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        crate::platform::private_file(&mut options);
        std::io::Write::write_all(&mut options.open(directory.join(&name))?, output.as_bytes())?;
        Ok(name)
    })();
    match written {
        Ok(name) => {
            obj! { "output" => bounded_diagnostic(output, "", 900), "outputLog" => format!(".blame/logs/{name}") }
        }
        Err(_) => obj! { "output" => bounded_diagnostic(output, "", 4_000) },
    }
}

/// A random version-4 UUID, as `crypto.randomUUID()` writes it.
pub fn uuid() -> String {
    let seed = crate::identity::sha256_hex(
        format!(
            "{:?}{}{:?}",
            std::time::SystemTime::now(),
            std::process::id(),
            std::thread::current().id()
        )
        .as_bytes(),
    );
    let mut hex: Vec<char> = seed.chars().take(32).collect();
    hex[12] = '4';
    hex[16] = ['8', '9', 'a', 'b'][(hex[16].to_digit(16).unwrap_or(0) % 4) as usize];
    let hex: String = hex.into_iter().collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

const VALIDATION_MANIFESTS: [&str; 18] = [
    "package.json",
    "Cargo.toml",
    "go.mod",
    "pom.xml",
    "pyproject.toml",
    "setup.py",
    "setup.cfg",
    "pytest.ini",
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

fn dirname(path: &str) -> &str {
    path.rfind('/')
        .map_or(".", |index| if index == 0 { "/" } else { &path[..index] })
}

/// The member packages a check covers beyond its own: a workspace's check
/// runs its members.
#[derive(Clone, Debug, Default)]
pub struct Spans {
    directories: Vec<String>,
}

impl Spans {
    /// What the catalog says of one or several tasks of a directory.
    pub fn of<'a>(tasks: impl IntoIterator<Item = &'a Json>) -> Spans {
        Spans {
            directories: tasks
                .into_iter()
                .filter_map(|task| task.get("spans").and_then(Json::as_array))
                .flatten()
                .filter_map(|item| item.as_str().map(str::to_string))
                .collect(),
        }
    }
}

/// The changed paths a validation in `cwd` covers: those its package owns,
/// and those of the member packages it spans.
pub fn validation_scope_paths(
    paths: &[String],
    files: &[String],
    cwd: &str,
    spans: &Spans,
) -> Vec<String> {
    let mut packages: Vec<&str> = files
        .iter()
        .filter(|path| {
            let name = crate::pathx::basename(path);
            VALIDATION_MANIFESTS.contains(&name)
                || [".csproj", ".sln", ".slnx"]
                    .iter()
                    .any(|suffix| name.ends_with(suffix))
        })
        .map(|path| dirname(path))
        .filter(|directory| !spans.directories.iter().any(|spanned| spanned == directory))
        // A check's own directory is a package, whatever declares it.
        .chain(std::iter::once(cwd))
        .collect();
    packages.sort_by_key(|directory| std::cmp::Reverse(utf16_len(directory)));
    paths
        .iter()
        .filter(|path| {
            let owner = packages
                .iter()
                .find(|directory| **directory == "." || path.starts_with(&format!("{directory}/")))
                .copied()
                .unwrap_or(".");
            owner == cwd
        })
        .cloned()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounds_long_output() {
        let long = "x".repeat(100);
        let bounded = bounded_diagnostic(&long, "", 40);
        assert_eq!(
            bounded,
            format!(
                "{}\n… diagnostic truncated …\n{}",
                "x".repeat(4),
                "x".repeat(4)
            )
        );
        assert_eq!(utf16_suffix("abcdef", 2), "ef");
        assert_eq!(uuid().len(), 36);
    }

    #[test]
    fn a_long_command_output_keeps_whole_lines_around_what_it_omits() {
        let output: String = (1..=2_000).map(|line| format!("line {line}\n")).collect();
        let shown = command_output(&output);
        assert!(utf16_len(&shown) <= COMMAND_OUTPUT_LIMIT, "{}", shown.len());
        assert!(shown.starts_with("line 1\nline 2\n"));
        assert!(shown.ends_with("line 1999\nline 2000\n"));
        let note = shown
            .lines()
            .find(|line| line.contains(COMMAND_OUTPUT_OMITTED))
            .expect("a note");
        assert!(
            note.starts_with("… ") && note.contains(" lines ("),
            "{note}"
        );
        // Every line shown is whole.
        for line in shown.lines().filter(|line| !line.starts_with('…')) {
            assert!(line.starts_with("line "), "{line}");
        }
        let short = "a\nb\n";
        assert_eq!(command_output(short), short);
    }

    #[test]
    fn a_run_of_identical_lines_is_shown_once_and_counted() {
        let output = format!("start\n{}y\n\n\n\n\nend", "y\n".repeat(500));
        assert_eq!(
            without_repeats(&output),
            "start\ny\n[the line above repeats 500 more times]\n\n\n\n\nend"
        );
        let few = "a\na\na\nb\n";
        assert!(matches!(without_repeats(few), Cow::Borrowed(_)));
    }

    #[test]
    fn binary_lines_become_one_note_between_text() {
        let binary =
            "\u{7F}ELF\u{2}\u{1}\u{1}\0\0\0\0\0\0\0\0\0\u{3}\0\u{FFFD}\u{FFFD}\n".repeat(3);
        let output = format!("#!/bin/sh\nexec zig ar \"$@\"\n{binary}done\n");
        assert_eq!(
            without_binary(&output),
            format!(
                "#!/bin/sh\nexec zig ar \"$@\"\n[{} bytes of binary output omitted: inspect the file with `file`, `strings` or `od`]\ndone\n",
                binary.len()
            )
        );
        let text = "tab\tseparated \u{1B}[32mgreen\u{1B}[0m caf\u{E9}\n";
        assert!(matches!(without_binary(text), Cow::Borrowed(_)));
    }

    #[test]
    fn scopes_paths_to_their_package() {
        let files = vec!["package.json".to_string(), "web/package.json".to_string()];
        let paths = vec!["src/a.ts".to_string(), "web/b.ts".to_string()];
        assert_eq!(
            validation_scope_paths(&paths, &files, "web", &Spans::default()),
            ["web/b.ts"]
        );
        assert_eq!(
            validation_scope_paths(&paths, &files, ".", &Spans::default()),
            ["src/a.ts"]
        );
    }
}
