use crate::media::{is_subtitle, is_video, stem};
use std::path::{Path, PathBuf};

const SUBTITLE_DIRS: &[&str] = &["subs", "subtitles", "sub"];

/// External subtitles that belong to this exact video.
///
/// A subtitle goes to the video whose name it starts with (the longest such
/// name wins), or, for differently named files, to the only video with the
/// same episode number. A folder with one video also takes the subtitles
/// beside it that do not name another episode, year or part.
pub fn adjacent_subtitles(video: &Path) -> Vec<String> {
    let Some(dir) = video.parent() else {
        return Vec::new();
    };
    Folder::read(dir).subtitles_for(video)
}

/// One directory's videos and subtitles, read once for all of its files.
pub struct Folder {
    videos: Vec<(PathBuf, String)>,
    subtitles: Vec<Candidate>,
}

struct Candidate {
    path: PathBuf,
    stem: String,
    /// Inside a `Subs` folder, where names are often only a track number.
    nested: bool,
    /// Name of the per-video folder below `Subs`, when there is one.
    group: Option<String>,
}

impl Folder {
    pub fn read(dir: &Path) -> Self {
        let mut folder = Folder {
            videos: Vec::new(),
            subtitles: Vec::new(),
        };
        for (path, is_dir) in list(dir) {
            if is_dir {
                let is_subs = path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| {
                        SUBTITLE_DIRS.contains(&name.to_ascii_lowercase().as_str())
                    });
                if is_subs {
                    folder.read_nested(&path);
                }
            } else if is_video(&path) {
                if let Some(stem) = stem(&path) {
                    folder.videos.push((path, stem));
                }
            } else {
                folder.add(path, false, None);
            }
        }
        folder
    }

    fn read_nested(&mut self, dir: &Path) {
        for (path, is_dir) in list(dir) {
            if !is_dir {
                self.add(path, true, None);
                continue;
            }
            let group = path
                .file_name()
                .and_then(|name| name.to_str())
                .map(str::to_lowercase);
            for (inner, inner_is_dir) in list(&path) {
                if !inner_is_dir {
                    self.add(inner, true, group.clone());
                }
            }
        }
    }

    fn add(&mut self, path: PathBuf, nested: bool, group: Option<String>) {
        if !is_subtitle(&path) {
            return;
        }
        if let Some(stem) = stem(&path) {
            self.subtitles.push(Candidate {
                path,
                stem,
                nested,
                group,
            });
        }
    }

    pub fn subtitles_for(&self, video: &Path) -> Vec<String> {
        let Some(own) = stem(video) else {
            return Vec::new();
        };
        let mut out: Vec<String> = self
            .subtitles
            .iter()
            .filter(|subtitle| self.belongs(subtitle, &own))
            .map(|subtitle| subtitle.path.to_string_lossy().to_string())
            .collect();
        out.sort();
        out
    }

    fn belongs(&self, subtitle: &Candidate, own: &str) -> bool {
        if let Some(group) = &subtitle.group {
            if self.stems().any(|stem| stem == group) {
                return group == own;
            }
        }
        if let Some(best) = self
            .stems()
            .filter(|stem| names_video(&subtitle.stem, stem))
            .max_by_key(|stem| stem.len())
        {
            return best == own;
        }
        let named = subtitle.group.as_deref().unwrap_or(&subtitle.stem);
        if let Some(marker) = episode(&subtitle.stem).or_else(|| episode(named)) {
            let mut same = self.stems().filter(|stem| episode(stem) == Some(marker));
            return same.next() == Some(own) && same.next().is_none();
        }
        // Release folders often rename the video but not its subtitles.
        let mut features = self.stems().filter(|stem| !is_bonus(stem));
        let only = features.next();
        if features.next().is_some() || only != Some(own) {
            return false;
        }
        if episode(own).is_some() && !subtitle.nested && subtitle.group.is_none() {
            return subtitle_tags_only(&subtitle.stem);
        }
        match (year(own), year(&subtitle.stem)) {
            (Some(a), Some(b)) if a != b => return false,
            _ => {}
        }
        subtitle.nested || !is_other_part(&subtitle.stem, own)
    }

    fn stems(&self) -> impl Iterator<Item = &str> {
        self.videos.iter().map(|(_, stem)| stem.as_str())
    }
}

fn list(dir: &Path) -> Vec<(PathBuf, bool)> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let kind = entry.file_type().ok()?;
            (kind.is_file() || kind.is_dir()).then(|| (entry.path(), kind.is_dir()))
        })
        .collect()
}

fn is_separator(c: char) -> bool {
    matches!(c, '.' | '-' | '_' | ' ' | '(' | '[' | ')' | ']')
}

/// "Movie.en.srt" names "Movie"; "Movie-2.srt" and "Movies.srt" do not.
fn names_video(subtitle: &str, video: &str) -> bool {
    match subtitle.strip_prefix(video) {
        Some("") => true,
        Some(rest) => rest.starts_with(is_separator) && !starts_with_part(rest),
        None => false,
    }
}

fn starts_with_part(rest: &str) -> bool {
    let mut words = rest.split(is_separator).filter(|word| !word.is_empty());
    match words.next() {
        Some(word) if word.len() <= 2 && word.bytes().all(|b| b.is_ascii_digit()) => true,
        Some("part" | "cd" | "disc" | "vol" | "volume") => true,
        _ => false,
    }
}

fn is_other_part(subtitle: &str, video: &str) -> bool {
    subtitle.strip_prefix(video).is_some_and(starts_with_part)
}

fn is_bonus(stem: &str) -> bool {
    stem.split(|c: char| !c.is_alphanumeric())
        .any(|word| matches!(word, "sample" | "trailer" | "featurette"))
}

/// Next to a single episode, only a bare language file ("English.srt",
/// "ar.forced.srt") is certain to be about it.
fn subtitle_tags_only(stem: &str) -> bool {
    stem.split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .all(|word| word.len() <= 3 || LANGUAGE_WORDS.contains(&word))
}

const LANGUAGE_WORDS: &[&str] = &[
    "arabic",
    "brazilian",
    "chinese",
    "commentary",
    "danish",
    "default",
    "dutch",
    "english",
    "finnish",
    "forced",
    "french",
    "full",
    "german",
    "greek",
    "hebrew",
    "hindi",
    "indonesian",
    "italian",
    "japanese",
    "korean",
    "norwegian",
    "persian",
    "polish",
    "portuguese",
    "romanian",
    "russian",
    "signs",
    "songs",
    "spanish",
    "subtitle",
    "subtitles",
    "swedish",
    "thai",
    "turkish",
    "vietnamese",
];

/// The first `S01E02` or `1x02` in a name.
fn episode(stem: &str) -> Option<(u32, u32)> {
    let bytes = stem.as_bytes();
    let digits = |from: usize, max: usize| -> Option<(u32, usize)> {
        let len = bytes[from..]
            .iter()
            .take(max + 1)
            .take_while(|b| b.is_ascii_digit())
            .count();
        (1..=max)
            .contains(&len)
            .then(|| (stem[from..from + len].parse().unwrap_or(0), from + len))
    };
    for at in 0..bytes.len() {
        if at > 0 && bytes[at - 1].is_ascii_alphanumeric() {
            continue;
        }
        if bytes[at] == b's' {
            if let Some((season, mut next)) = digits(at + 1, 2) {
                while next < bytes.len() && matches!(bytes[next], b' ' | b'.' | b'_' | b'-') {
                    next += 1;
                }
                if bytes.get(next) == Some(&b'e') {
                    if let Some((number, _)) = digits(next + 1, 4) {
                        return Some((season, number));
                    }
                }
            }
        } else if bytes[at].is_ascii_digit() {
            if let Some((season, next)) = digits(at, 2) {
                if bytes.get(next) == Some(&b'x') {
                    if let Some((number, _)) = digits(next + 1, 3) {
                        return Some((season, number));
                    }
                }
            }
        }
    }
    None
}

fn year(stem: &str) -> Option<u32> {
    stem.split(|c: char| !c.is_ascii_digit())
        .filter(|word| word.len() == 4)
        .filter_map(|word| word.parse().ok())
        .find(|value| (1900..2100).contains(value))
}

/// Newest change among the .nfo files that can describe this video, so an
/// edited one can be told from one that was already read.
pub fn nfo_modified_ms(video: &Path) -> Option<u64> {
    let dir = video.parent()?;
    let own = video.with_extension("nfo");
    let mut names = vec![own, dir.join("movie.nfo"), dir.join("tvshow.nfo")];
    if let Some(parent) = dir.parent() {
        names.push(parent.join("tvshow.nfo"));
    }
    names
        .iter()
        .filter_map(|path| std::fs::metadata(path).ok())
        .filter_map(|meta| crate::scan::modified_ms(&meta))
        .max()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(files: &[&str], video: &str) -> Vec<String> {
        let dir = tempfile::tempdir().unwrap();
        for file in files.iter().chain([&video]) {
            let path = dir.path().join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"x").unwrap();
        }
        adjacent_subtitles(&dir.path().join(video))
            .into_iter()
            .map(|path| {
                Path::new(&path)
                    .strip_prefix(dir.path())
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/")
            })
            .collect()
    }

    #[test]
    fn language_and_forced_suffixes_belong_to_the_video() {
        assert_eq!(
            found(
                &[
                    "Movie.srt",
                    "Movie.ar.srt",
                    "movie.EN.forced.ass",
                    "Movie [English].srt",
                    "Movies.srt",
                    "Other.mkv"
                ],
                "Movie.mkv"
            ),
            [
                "Movie [English].srt",
                "Movie.ar.srt",
                "Movie.srt",
                "movie.EN.forced.ass"
            ]
        );
    }

    #[test]
    fn the_longest_matching_video_name_wins() {
        let files = [
            "Movie Extended.mkv",
            "Movie Extended.en.srt",
            "Movie.en.srt",
        ];
        assert_eq!(found(&files, "Movie.mkv"), ["Movie.en.srt"]);
        assert_eq!(
            found(
                &["Movie.mkv", "Movie Extended.en.srt"],
                "Movie Extended.mkv"
            ),
            ["Movie Extended.en.srt"]
        );
    }

    #[test]
    fn a_sequel_or_second_disc_is_not_a_language_suffix() {
        assert!(found(
            &["Movie-2.srt", "Movie 2.srt", "Movie.part.2.srt"],
            "Movie.mkv"
        )
        .is_empty());
    }

    #[test]
    fn a_single_movie_takes_differently_named_subtitles() {
        assert_eq!(
            found(
                &["release-group.srt", "Movie-sample.mkv"],
                "Movie.2020.1080p.mkv"
            ),
            ["release-group.srt"]
        );
        assert!(found(&["Remake.1999.srt"], "Movie.2020.1080p.mkv").is_empty());
    }

    #[test]
    fn episodes_only_take_subtitles_for_the_same_episode() {
        let files = [
            "Show.S01E02.1080p.mkv",
            "show - 1x02 - name.srt",
            "Show.S01E03.srt",
            "Show S01 E01 WEB.ar.srt",
        ];
        assert_eq!(
            found(&files, "Show.S01E01.720p.mkv"),
            ["Show S01 E01 WEB.ar.srt"]
        );
        assert_eq!(
            found(&files, "Show.S01E02.1080p.mkv"),
            ["show - 1x02 - name.srt"]
        );
    }

    #[test]
    fn a_lone_episode_refuses_another_episode_and_other_titles() {
        assert_eq!(
            found(
                &[
                    "Show.S01E02.srt",
                    "Another Show.srt",
                    "Arabic.srt",
                    "eng.srt"
                ],
                "Show.S01E01.mkv"
            ),
            ["Arabic.srt", "eng.srt"]
        );
    }

    #[test]
    fn subs_folders_are_searched_without_mixing_episodes() {
        assert_eq!(
            found(&["Subs/2_English.srt"], "Movie.mkv"),
            ["Subs/2_English.srt"]
        );
        let files = [
            "Show.S01E02.mkv",
            "Subs/Show.S01E01/2_English.srt",
            "Subs/Show.S01E02/2_English.srt",
            "Subs/3_Arabic.srt",
        ];
        assert_eq!(
            found(&files, "Show.S01E01.mkv"),
            ["Subs/Show.S01E01/2_English.srt"]
        );
    }

    #[test]
    fn two_copies_of_an_episode_do_not_share_an_unnamed_subtitle() {
        let files = ["Show.S01E01.1080p.mkv", "s01e01.srt"];
        assert!(found(&files, "Show.S01E01.720p.mkv").is_empty());
    }

    #[test]
    fn markers_and_years_are_read_only_as_whole_words() {
        assert_eq!(episode("show.s02e10.x264"), Some((2, 10)));
        assert_eq!(episode("show 2x5"), Some((2, 5)));
        assert_eq!(episode("movie.x264.1080p"), None);
        assert_eq!(episode("1920x1080"), None);
        assert_eq!(year("movie.1080p.2019"), Some(2019));
    }

    #[test]
    fn non_ascii_names_are_matched() {
        assert_eq!(
            found(&["فيلم.ar.srt", "آخر.mkv"], "فيلم.mkv"),
            ["فيلم.ar.srt"]
        );
    }
}
