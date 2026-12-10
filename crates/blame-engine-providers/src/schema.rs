//! Tool input schemas as the providers take them.
//!
//! A tool's schema may be a union at its top: run_task's is
//! `{"type": "object", "oneOf": [...]}`, one branch per `kind`. Anthropic
//! refuses `oneOf`, `anyOf` and `allOf` at the top of a tool's
//! `input_schema` (HTTP 400), and Gemini and OpenAI's strict mode take them
//! badly, so the model is sent one plain object schema instead. That schema
//! only guides the model: the tool still checks each input against its own
//! schema (the harness parses run_task's input as its discriminated union).

use serde_json::{Map, Value, json};

/// The keywords a provider refuses at the top of a tool's input schema.
const COMBINATORS: [&str; 3] = ["oneOf", "anyOf", "allOf"];

/// The keywords of the object itself, which flattening rewrites.
const OBJECT_KEYS: [&str; 3] = ["properties", "required", "additionalProperties"];

/// Keywords a discriminator's branches may differ by and still make one
/// `enum`; besides `const`, they are only annotations.
const DISCRIMINATOR_KEYS: [&str; 4] = ["const", "description", "default", "title"];

/// `schema` as it goes on the wire: unchanged without a union at its top,
/// else one object schema whose
/// - `properties` are every branch's; a property the branches give
///   different schemas is one `enum` when each gives a `const` (a
///   discriminator such as `kind`), else an `anyOf` of them;
/// - `required` names what every branch requires;
/// - `additionalProperties` is `false` when every branch says so.
///
/// `allOf` branches all apply, so for them `required` names what any branch
/// requires, `false` from one branch closes the object and differing
/// schemas become an `allOf`. The schema's other keys (`type`,
/// `description`, `$defs`…) stay as they are.
pub(crate) fn wire_schema(schema: &Value) -> Value {
    let Value::Object(root) = schema else {
        return schema.clone();
    };
    if !COMBINATORS.iter().any(|key| root.contains_key(*key)) {
        return schema.clone();
    }
    // The schema's own properties apply beside its unions.
    let mut parts = vec![Shape::of(schema).unwrap_or_default()];
    for key in COMBINATORS {
        let Some(Value::Array(branches)) = root.get(key) else {
            continue;
        };
        // A branch may be a union itself.
        let branches = branches.iter().map(wire_schema);
        parts.push(if key == "allOf" {
            Shape::all(branches.map(|branch| Shape::of(&branch).unwrap_or_default()))
        } else {
            Shape::any(branches.filter_map(|branch| Shape::of(&branch)))
        });
    }
    let flat = Shape::all(parts.into_iter());

    let mut out = Map::new();
    if !root.contains_key("type") {
        out.insert("type".into(), json!("object"));
    }
    // The flattened keys take the place of the first key they replace.
    let mut placed = false;
    for (key, value) in root {
        if !COMBINATORS.contains(&key.as_str()) && !OBJECT_KEYS.contains(&key.as_str()) {
            out.insert(key.clone(), value.clone());
        } else if !placed {
            placed = true;
            out.insert("properties".into(), Value::Object(flat.properties.clone()));
            if !flat.required.is_empty() {
                out.insert("required".into(), json!(flat.required));
            }
            if flat.closed {
                out.insert("additionalProperties".into(), json!(false));
            } else if let Some(additional) = root.get("additionalProperties") {
                out.insert("additionalProperties".into(), additional.clone());
            }
        }
    }
    Value::Object(out)
}

/// What an object schema says of the object: its properties, what it
/// requires, whether it allows other properties.
#[derive(Default)]
struct Shape {
    properties: Map<String, Value>,
    required: Vec<String>,
    closed: bool,
}

impl Shape {
    /// The shape of `schema`; `None` when no object matches it (`false`, or
    /// a type other than `object`), which a union then leaves out.
    fn of(schema: &Value) -> Option<Shape> {
        let map = match schema {
            Value::Object(map) => map,
            Value::Bool(false) => return None,
            _ => return Some(Shape::default()),
        };
        let holds_object = match map.get("type") {
            Some(Value::String(name)) => name == "object",
            Some(Value::Array(names)) => names.iter().any(|name| name == "object"),
            _ => true,
        };
        if !holds_object {
            return None;
        }
        Some(Shape {
            properties: match map.get("properties") {
                Some(Value::Object(properties)) => properties.clone(),
                _ => Map::new(),
            },
            required: match map.get("required") {
                Some(Value::Array(names)) => names
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect(),
                _ => Vec::new(),
            },
            closed: map.get("additionalProperties") == Some(&Value::Bool(false)),
        })
    }

    /// The shape of an object matching any of `branches` (`oneOf`, `anyOf`).
    fn any(branches: impl Iterator<Item = Shape>) -> Shape {
        let branches: Vec<Shape> = branches.collect();
        let Some((first, others)) = branches.split_first() else {
            return Shape::default();
        };
        Shape {
            properties: merge(&branches, either),
            required: first
                .required
                .iter()
                .filter(|name| others.iter().all(|other| other.required.contains(name)))
                .cloned()
                .collect(),
            closed: branches.iter().all(|branch| branch.closed),
        }
    }

    /// The shape of an object matching all of `parts` (`allOf`, and a
    /// schema's own properties beside its unions).
    fn all(parts: impl Iterator<Item = Shape>) -> Shape {
        let parts: Vec<Shape> = parts.collect();
        let mut required: Vec<String> = Vec::new();
        for name in parts.iter().flat_map(|part| &part.required) {
            if !required.contains(name) {
                required.push(name.clone());
            }
        }
        Shape {
            properties: merge(&parts, both),
            required,
            closed: parts.iter().any(|part| part.closed),
        }
    }
}

/// The properties of `shapes`, in the order they first appear, each
/// property's schemas joined by `join`.
fn merge(shapes: &[Shape], join: fn(Vec<Value>) -> Value) -> Map<String, Value> {
    let mut schemas: Vec<(&String, Vec<Value>)> = Vec::new();
    for (name, schema) in shapes.iter().flat_map(|shape| &shape.properties) {
        let at = match schemas.iter().position(|(known, _)| *known == name) {
            Some(at) => at,
            None => {
                schemas.push((name, Vec::new()));
                schemas.len() - 1
            }
        };
        if !schemas[at].1.contains(schema) {
            schemas[at].1.push(schema.clone());
        }
    }
    schemas
        .into_iter()
        .map(|(name, schemas)| (name.clone(), join(schemas)))
        .collect()
}

/// A property that may take any of `schemas`, all different.
fn either(mut schemas: Vec<Value>) -> Value {
    if schemas.len() == 1 {
        return schemas.remove(0);
    }
    discriminator(&schemas).unwrap_or_else(|| json!({ "anyOf": schemas }))
}

/// A property that must match all of `schemas`, all different.
fn both(mut schemas: Vec<Value>) -> Value {
    if schemas.len() == 1 {
        return schemas.remove(0);
    }
    json!({ "allOf": schemas })
}

/// Schemas that differ only by their `const` and annotations (run_task's
/// `kind`) as one `enum` of the values. Its description says what each
/// value is for, as the branches described it.
fn discriminator(schemas: &[Value]) -> Option<Value> {
    let mut common: Option<Map<String, Value>> = None;
    let mut values: Vec<Value> = Vec::new();
    let mut notes: Vec<(&Value, &str)> = Vec::new();
    for schema in schemas {
        let Value::Object(map) = schema else {
            return None;
        };
        let value = map.get("const")?;
        let rest: Map<String, Value> = map
            .iter()
            .filter(|(key, _)| !DISCRIMINATOR_KEYS.contains(&key.as_str()))
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect();
        match &common {
            None => common = Some(rest),
            Some(common) if *common == rest => {}
            Some(_) => return None,
        }
        if !values.contains(value) {
            values.push(value.clone());
        }
        if let Some(Value::String(text)) = map.get("description") {
            notes.push((value, text));
        }
    }
    let mut merged = common?;
    merged.insert("enum".into(), Value::Array(values));
    let same = notes.len() == schemas.len() && notes.iter().all(|(_, text)| *text == notes[0].1);
    if same {
        merged.insert("description".into(), json!(notes[0].1));
    } else if !notes.is_empty() {
        let lines: Vec<String> = notes
            .iter()
            .map(|(value, text)| {
                let value = value
                    .as_str()
                    .map_or_else(|| value.to_string(), str::to_owned);
                format!("{value}: {text}")
            })
            .collect();
        merged.insert("description".into(), json!(lines.join("\n")));
    }
    Some(Value::Object(merged))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn schema(text: &str) -> Value {
        serde_json::from_str(text).expect("a schema")
    }

    fn run_task() -> Value {
        schema(include_str!("../../blame-harness/schemas/run_task.json"))
    }

    fn run_task_analyze() -> Value {
        schema(include_str!(
            "../../blame-harness/schemas/run_task_analyze.json"
        ))
    }

    fn has_top_level_union(schema: &Value) -> bool {
        COMBINATORS.iter().any(|key| schema.get(key).is_some())
    }

    #[test]
    fn run_task_becomes_one_object() {
        let original = run_task();
        let flat = wire_schema(&original);
        assert!(!has_top_level_union(&flat), "{flat}");
        assert_eq!(flat["type"], "object");
        // Every branch closes the object and requires only `kind` in common.
        assert_eq!(flat["required"], json!(["kind"]));
        assert_eq!(flat["additionalProperties"], json!(false));

        let names: Vec<&str> = flat["properties"]
            .as_object()
            .expect("properties")
            .keys()
            .map(String::as_str)
            .collect();
        let mut sorted = names.clone();
        sorted.sort_unstable();
        assert_eq!(
            sorted,
            [
                "action",
                "args",
                "command",
                "cursor",
                "cwd",
                "file",
                "from",
                "kind",
                "match",
                "minutes",
                "packagePath",
                "packages",
                "pid",
                "run",
                "task",
                "until",
            ]
        );

        // The discriminator: one enum, each value's description kept.
        let kind = &flat["properties"]["kind"];
        assert_eq!(kind["type"], "string");
        assert_eq!(
            kind["enum"],
            json!(["inspect", "wait", "project", "command", "dependency"])
        );
        assert_eq!(kind.get("const"), None);
        assert_eq!(
            kind["description"],
            "inspect: Waits on a command run_task started; it does not run a new command.\n\
             wait: Waits, running nothing, on a job you detached (nohup … &) until its process ends, a new line of its log matches, or the minutes run out; use it instead of sleep commands to follow a long job.\n\
             dependency: Node package.json dependencies only; use command for other package managers."
        );

        // A property two branches give the same schema keeps it as is.
        assert_eq!(
            flat["properties"]["packagePath"],
            original["oneOf"][2]["properties"]["packagePath"]
        );
        assert_eq!(
            flat["properties"]["run"],
            original["oneOf"][0]["properties"]["run"]
        );
    }

    #[test]
    fn run_task_with_analyze_becomes_one_object() {
        let flat = wire_schema(&run_task_analyze());
        assert!(!has_top_level_union(&flat), "{flat}");
        assert_eq!(flat["required"], json!(["kind"]));
        assert_eq!(flat["additionalProperties"], json!(false));
        assert_eq!(
            flat["properties"]["kind"]["enum"],
            json!([
                "analyze",
                "inspect",
                "wait",
                "project",
                "command",
                "dependency"
            ])
        );
        // The analyze branch's nested `anyOf` stays below the top.
        assert!(
            flat["properties"]["inputs"]["additionalProperties"]["anyOf"].is_array(),
            "{flat}"
        );
    }

    #[test]
    fn a_schema_without_a_top_level_union_is_unchanged() {
        for text in [
            include_str!("../../blame-harness/schemas/search_code.json"),
            include_str!("../../blame-harness/schemas/read_code.json"),
            include_str!("../../blame-harness/schemas/edit_code.json"),
            include_str!("../../blame-harness/schemas/finish_task.json"),
            r#"{"type":"object","properties":{"a":{"anyOf":[{"type":"string"},{"type":"integer"}]}},"required":["a"]}"#,
            r#"{"type":"object"}"#,
            "true",
        ] {
            let original = schema(text);
            let wire = wire_schema(&original);
            assert_eq!(wire, original);
            // Byte for byte, key order included.
            assert_eq!(
                serde_json::to_string(&wire).expect("json"),
                serde_json::to_string(&original).expect("json")
            );
        }
    }

    #[test]
    fn required_is_what_every_branch_requires() {
        let flat = wire_schema(&json!({
            "type": "object",
            "description": "Either.",
            "anyOf": [
                {
                    "type": "object",
                    "properties": {"a": {"type": "string"}, "b": {"type": "string"}, "c": {"type": "string"}},
                    "required": ["a", "b", "c"],
                    "additionalProperties": false,
                },
                {
                    "type": "object",
                    "properties": {"a": {"type": "integer"}, "c": {"type": "string"}},
                    "required": ["c", "a"],
                },
            ],
            "$defs": {"x": {"type": "string"}},
        }));
        assert_eq!(
            flat,
            json!({
                "type": "object",
                "description": "Either.",
                "properties": {
                    "a": {"anyOf": [{"type": "string"}, {"type": "integer"}]},
                    "b": {"type": "string"},
                    "c": {"type": "string"},
                },
                "required": ["a", "c"],
                "$defs": {"x": {"type": "string"}},
            })
        );
        // One branch leaves the object open: so is the union.
        assert_eq!(flat.get("additionalProperties"), None);

        // A branch requiring nothing leaves nothing required.
        let flat = wire_schema(&json!({
            "type": "object",
            "oneOf": [
                {"properties": {"a": {"type": "string"}}, "required": ["a"]},
                {"properties": {"b": {"type": "string"}}},
            ],
        }));
        assert_eq!(flat.get("required"), None);
    }

    #[test]
    fn all_of_requires_what_any_part_requires() {
        let flat = wire_schema(&json!({
            "allOf": [
                {"properties": {"a": {"type": "string"}}, "required": ["a"]},
                {
                    "properties": {"a": {"minLength": 1}, "b": {"type": "string"}},
                    "required": ["b"],
                    "additionalProperties": false,
                },
            ],
        }));
        assert_eq!(
            flat,
            json!({
                "type": "object",
                "properties": {
                    "a": {"allOf": [{"type": "string"}, {"minLength": 1}]},
                    "b": {"type": "string"},
                },
                "required": ["a", "b"],
                "additionalProperties": false,
            })
        );
    }

    #[test]
    fn the_schema_s_own_properties_apply_beside_its_union() {
        let flat = wire_schema(&json!({
            "type": "object",
            "properties": {"id": {"type": "string"}},
            "required": ["id"],
            "oneOf": [
                {"properties": {"kind": {"const": "a"}}, "required": ["kind"], "additionalProperties": false},
                {"properties": {"kind": {"const": "b"}}, "required": ["kind"], "additionalProperties": false},
                // No object matches it: it adds nothing.
                {"type": "string"},
                false,
            ],
        }));
        assert_eq!(
            flat,
            json!({
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "kind": {"enum": ["a", "b"]},
                },
                "required": ["id", "kind"],
                "additionalProperties": false,
            })
        );
    }
}
