import json
import unittest

from backend.writing.chapterEdits.anchors import blockMapForPrompt, chapterBlocks
from backend.writing.chapterEdits.applyEdits import applyChapterEdits
from backend.writing.chapterEdits.editErrors import (
    CHAPTER_EDIT_CONFLICTING_EDITS,
    CHAPTER_EDIT_INVALID_JSON,
    CHAPTER_EDIT_INVALID_OPERATION,
    CHAPTER_EDIT_TARGET_MISMATCH,
    CHAPTER_EDIT_TRUNCATED,
    ChapterEditError,
)
from backend.writing.chapterEdits.editSchema import chapterEditBatchSchema, chapterEditOperationSchema
from backend.writing.chapterEdits.parseEdits import parseChapterEditBatch
from backend.writing.chapterEdits.validateEdits import validateChapterOperation
from backend.stories.storyRows import wordDiffCounts


class WordDiffCountsTest(unittest.TestCase):
    def test_appended_paragraph_counts_its_words(self):
        self.assertEqual(wordDiffCounts("one two", "one two\n\nthree four five"), (3, 0))

    def test_deleted_paragraph_counts_its_words(self):
        self.assertEqual(wordDiffCounts("one two\n\nthree four", "one two"), (0, 2))

    def test_one_swapped_word_scores_one_not_the_whole_paragraph(self):
        #the whole reason for words, under line counting both of these scored +1 -1
        paragraph = "the cat sat quietly on the warm stone wall"
        tweaked = "the cat sat quietly on the cold stone wall"
        self.assertEqual(wordDiffCounts(paragraph, tweaked), (1, 1))

        rewritten = "a dog barked loudly beneath a broken wooden fence"
        added, removed = wordDiffCounts(paragraph, rewritten)
        self.assertGreater(added, 5)
        self.assertGreater(removed, 5)

    def test_identical_text_is_a_no_op(self):
        self.assertEqual(wordDiffCounts("one two", "one two"), (0, 0))

    def test_blank_line_churn_alone_changes_nothing(self):
        #paragraph spacing shifting around is not an edit and should not inflate the counts
        self.assertEqual(wordDiffCounts("one\n\ntwo", "one\n\n\n\ntwo\n"), (0, 0))

    def test_common_words_are_not_written_off_as_noise(self):
        #difflib autojunk would discard "the" on longer text and undercount, this guards that it stays off
        before = " ".join(["the"] * 40)
        after = " ".join(["the"] * 40 + ["and"])
        self.assertEqual(wordDiffCounts(before, after), (1, 0))

    def test_empty_sides_count_every_word(self):
        self.assertEqual(wordDiffCounts("", "one two\n\nthree"), (3, 0))
        self.assertEqual(wordDiffCounts("one two\n\nthree", ""), (0, 3))

    def test_none_is_treated_as_empty(self):
        self.assertEqual(wordDiffCounts(None, "one"), (1, 0))


class ChapterEditBatchTest(unittest.TestCase):
    def setUp(self):
        self.content = "one alpha\n\ntwo bravo\n\nthree charlie\n\nfour delta"
        self.blocks = chapterBlocks(self.content)

    def edit(self, index, newText):
        block = self.blocks[index]
        return {
            "operation": "replaceBlock",
            "blockId": block["blockId"],
            "anchorText": block["anchorText"],
            "newText": newText,
        }

    def batch(self, *edits, revision=7):
        return {"chapterRevision": revision, "edits": list(edits)}

    def assertErrorCode(self, callback, code):
        with self.assertRaises(ChapterEditError) as context:
            callback()
        self.assertEqual(context.exception.code, code)

    def test_two_distant_edits_leave_the_middle_untouched(self):
        #the entire reason this exists, before it the model had to sweep 1 through 4 and retype the middle from memory
        result = applyChapterEdits(
            self.content,
            self.batch(self.edit(0, "one EDITED"), self.edit(3, "four EDITED")),
        )
        self.assertEqual(
            result["content"],
            "one EDITED\n\ntwo bravo\n\nthree charlie\n\nfour EDITED",
        )

    def test_order_in_the_array_does_not_matter(self):
        forwards = applyChapterEdits(
            self.content,
            self.batch(self.edit(0, "A"), self.edit(2, "B"), self.edit(3, "C")),
        )
        backwards = applyChapterEdits(
            self.content,
            self.batch(self.edit(3, "C"), self.edit(2, "B"), self.edit(0, "A")),
        )
        self.assertEqual(forwards["content"], backwards["content"])
        self.assertEqual(forwards["content"], "A\n\ntwo bravo\n\nB\n\nC")

    def test_mixed_operations_apply_against_one_snapshot(self):
        insert = {
            "operation": "insertAfterBlock",
            "blockId": self.blocks[0]["blockId"],
            "anchorText": self.blocks[0]["anchorText"],
            "newText": "inserted line",
        }
        result = applyChapterEdits(
            self.content, self.batch(insert, self.edit(3, "four EDITED"))
        )
        self.assertEqual(
            result["content"],
            "one alpha\n\ninserted line\n\ntwo bravo\n\nthree charlie\n\nfour EDITED",
        )

    def test_single_newlines_in_generated_prose_become_paragraph_breaks(self):
        result = applyChapterEdits(
            self.content,
            self.batch(self.edit(1, "first new paragraph\nsecond new paragraph")),
        )

        self.assertIn(
            "first new paragraph\n\nsecond new paragraph",
            result["content"],
        )
        self.assertEqual(
            result["edits"][0]["appliedText"],
            "first new paragraph\n\nsecond new paragraph",
        )

    def test_generated_prose_normalizes_line_endings_and_extra_blank_lines(self):
        result = applyChapterEdits(
            self.content,
            self.batch(self.edit(1, "first paragraph  \r\n\r\n\r\nsecond paragraph")),
        )

        self.assertIn("first paragraph\n\nsecond paragraph", result["content"])

    def test_markdown_list_lines_stay_in_one_list(self):
        result = applyChapterEdits(
            self.content,
            self.batch(self.edit(1, "- first item\n- second item")),
        )

        self.assertIn("- first item\n- second item", result["content"])

    def test_code_fence_whitespace_is_left_alone(self):
        code = "```text\nFirst.Second\n\n\nlast line\n```"
        result = applyChapterEdits(
            self.content,
            self.batch(self.edit(1, code)),
        )

        self.assertIn(code, result["content"])

    def test_paragraph_arrays_become_blank_line_separated_prose(self):
        result = applyChapterEdits(
            self.content,
            self.batch(self.edit(1, ["first new paragraph", "second new paragraph"])),
        )

        self.assertEqual(
            result["edits"][0]["appliedText"],
            "first new paragraph\n\nsecond new paragraph",
        )

    def test_blank_paragraph_entries_are_dropped(self):
        result = applyChapterEdits(
            self.content,
            self.batch(self.edit(1, ["kept paragraph", "   ", "", "second kept"])),
        )

        self.assertEqual(result["edits"][0]["appliedText"], "kept paragraph\n\nsecond kept")

    def test_an_empty_paragraph_array_is_rejected(self):
        self.assertErrorCode(
            lambda: applyChapterEdits(
                self.content,
                self.batch(self.edit(1, ["", "  "])),
            ),
            CHAPTER_EDIT_INVALID_OPERATION,
        )

    def test_sentences_joined_without_a_space_are_repaired(self):
        result = applyChapterEdits(
            self.content,
            self.batch(self.edit(1, ["The door closed.She heard the lock turn."])),
        )

        self.assertEqual(
            result["edits"][0]["appliedText"],
            "The door closed. She heard the lock turn.",
        )

    def test_repair_leaves_ellipses_and_initials_alone(self):
        prose = 'She read G.H. by lamplight. "...Fine. Sign here," A.J. said.'
        result = applyChapterEdits(
            self.content,
            self.batch(self.edit(1, [prose])),
        )

        self.assertEqual(result["edits"][0]["appliedText"], prose)

    def test_repair_puts_the_space_on_the_right_side_of_a_quote(self):
        result = applyChapterEdits(
            self.content,
            self.batch(self.edit(1, ["It cost effort.'You made a mistake.'She said nothing."])),
        )

        self.assertEqual(
            result["edits"][0]["appliedText"],
            "It cost effort. 'You made a mistake.' She said nothing.",
        )

    def test_repair_still_splits_a_sentence_ending_in_an_acronym(self):
        result = applyChapterEdits(
            self.content,
            self.batch(self.edit(1, ["He drove a BMW.She walked."])),
        )

        self.assertEqual(result["edits"][0]["appliedText"], "He drove a BMW. She walked.")

    def test_a_long_unbroken_response_gets_paragraph_breaks(self):
        sentences = [
            f"Sentence {index} carries enough ordinary words to resemble generated prose."
            for index in range(40)
        ]
        result = applyChapterEdits(
            self.content,
            self.batch(self.edit(1, " ".join(sentences))),
        )

        appliedText = result["edits"][0]["appliedText"]
        self.assertIn("\n\n", appliedText)
        self.assertEqual(appliedText.replace("\n\n", " "), " ".join(sentences))

    def test_a_long_run_on_sentence_is_kept_rather_than_discarded(self):
        prose = " ".join(["word"] * 301)
        result = applyChapterEdits(
            self.content,
            self.batch(self.edit(1, prose)),
        )

        self.assertEqual(result["edits"][0]["appliedText"], prose)

    def test_partial_mode_applies_every_edit_once_prose_is_repaired(self):
        result = applyChapterEdits(
            self.content,
            self.batch(
                self.edit(0, ["one rewritten"]),
                self.edit(2, ["This broke.Then it got worse."]),
            ),
            partial=True,
        )

        self.assertEqual(
            result["content"],
            "one rewritten\n\ntwo bravo\n\nThis broke. Then it got worse.\n\nfour delta",
        )
        self.assertEqual(result["rejected"], [])

    def test_two_edits_on_the_same_block_are_rejected(self):
        self.assertErrorCode(
            lambda: applyChapterEdits(
                self.content,
                self.batch(self.edit(1, "first"), self.edit(1, "second")),
            ),
            CHAPTER_EDIT_CONFLICTING_EDITS,
        )

    def test_a_range_overlapping_another_edit_is_rejected(self):
        spanning = {
            "operation": "replaceBlockRange",
            "startBlockId": self.blocks[0]["blockId"],
            "startAnchorText": self.blocks[0]["anchorText"],
            "endBlockId": self.blocks[2]["blockId"],
            "endAnchorText": self.blocks[2]["anchorText"],
            "newText": "swept",
        }
        self.assertErrorCode(
            lambda: applyChapterEdits(
                self.content, self.batch(spanning, self.edit(1, "clash"))
            ),
            CHAPTER_EDIT_CONFLICTING_EDITS,
        )

    def test_two_appends_are_rejected(self):
        append = {"operation": "appendToChapter", "newText": "tail"}
        self.assertErrorCode(
            lambda: applyChapterEdits(
                self.content, self.batch(append, dict(append))
            ),
            CHAPTER_EDIT_CONFLICTING_EDITS,
        )

    def badAnchorEdit(self, newText="orphan"):
        return {
            "operation": "replaceBlock",
            "blockId": "p_999",
            "anchorText": "a sentence that appears nowhere in this chapter at all",
            "newText": newText,
        }

    def test_partial_keeps_the_good_edits_and_reports_the_bad_one(self):
        #the whole point of flaw 3, one bad anchor used to take three good edits down with it
        result = applyChapterEdits(
            self.content,
            self.batch(self.edit(0, "one EDITED"), self.badAnchorEdit(), self.edit(3, "four EDITED")),
            partial=True,
        )

        self.assertEqual(
            result["content"],
            "one EDITED\n\ntwo bravo\n\nthree charlie\n\nfour EDITED",
        )
        self.assertEqual(len(result["edits"]), 2)
        self.assertEqual(len(result["rejected"]), 1)
        self.assertEqual(result["rejected"][0]["code"], CHAPTER_EDIT_TARGET_MISMATCH)
        self.assertEqual(result["rejected"][0]["operation"]["newText"], "orphan")

    def test_partial_still_fails_when_nothing_survives(self):
        self.assertErrorCode(
            lambda: applyChapterEdits(
                self.content,
                self.batch(self.badAnchorEdit(), self.badAnchorEdit("also orphan")),
                partial=True,
            ),
            CHAPTER_EDIT_TARGET_MISMATCH,
        )

    def test_partial_lets_the_first_claim_on_a_block_win(self):
        result = applyChapterEdits(
            self.content,
            self.batch(self.edit(1, "first"), self.edit(1, "second")),
            partial=True,
        )

        self.assertIn("first", result["content"])
        self.assertNotIn("second", result["content"])
        self.assertEqual(result["rejected"][0]["code"], CHAPTER_EDIT_CONFLICTING_EDITS)

    def test_partial_keeps_the_first_append_and_drops_the_second(self):
        append = {"operation": "appendToChapter", "newText": "tail"}
        result = applyChapterEdits(
            self.content,
            self.batch(append, {"operation": "appendToChapter", "newText": "second tail"}),
            partial=True,
        )

        self.assertTrue(result["content"].endswith("four delta\n\ntail"))
        self.assertEqual(result["rejected"][0]["code"], CHAPTER_EDIT_CONFLICTING_EDITS)

    def test_partial_leaves_a_clean_batch_with_nothing_rejected(self):
        result = applyChapterEdits(
            self.content,
            self.batch(self.edit(0, "one EDITED")),
            partial=True,
        )
        self.assertEqual(result["rejected"], [])

    def test_an_empty_edits_array_is_rejected(self):
        self.assertErrorCode(
            lambda: applyChapterEdits(self.content, self.batch()),
            CHAPTER_EDIT_INVALID_OPERATION,
        )

    def test_a_revision_number_from_the_model_is_ignored(self):
        result = applyChapterEdits(
            self.content, self.batch(self.edit(0, "x"), revision=6)
        )
        self.assertTrue(result["content"].startswith("x\n\ntwo bravo"))

    def test_a_leftover_revision_on_an_edit_is_tolerated(self):
        noisy = {**self.edit(0, "one EDITED"), "chapterRevision": 7}
        result = applyChapterEdits(self.content, self.batch(noisy))
        self.assertTrue(result["content"].startswith("one EDITED"))

    def test_a_bare_single_operation_still_parses(self):
        raw = json.dumps({
            "operation": "replaceBlock",
            "chapterRevision": 7,
            "blockId": self.blocks[0]["blockId"],
            "anchorText": self.blocks[0]["anchorText"],
            "newText": "one EDITED",
        })
        batch = parseChapterEditBatch(raw)
        self.assertEqual(len(batch["edits"]), 1)
        result = applyChapterEdits(self.content, batch)
        self.assertTrue(result["content"].startswith("one EDITED"))

    def test_the_envelope_shape_parses(self):
        raw = json.dumps({
            "chapterRevision": 7,
            "edits": [self.edit(0, "one EDITED"), self.edit(3, "four EDITED")],
        })
        result = applyChapterEdits(self.content, parseChapterEditBatch(raw))
        self.assertEqual(
            result["content"],
            "one EDITED\n\ntwo bravo\n\nthree charlie\n\nfour EDITED",
        )

    def test_a_batch_cut_off_mid_array_keeps_the_complete_edits(self):
        raw = json.dumps({
            "chapterRevision": 7,
            "edits": [self.edit(0, "one EDITED"), self.edit(3, "four EDITED")],
        })
        #chopped partway through the second edit, exactly what max_tokens does
        truncated = raw[:raw.rindex("four EDITED") + 4]

        batch = parseChapterEditBatch(truncated)
        self.assertTrue(batch["truncated"])
        self.assertEqual(len(batch["edits"]), 1)

        result = applyChapterEdits(self.content, batch, partial=True)
        self.assertTrue(result["content"].startswith("one EDITED"))

    def test_a_batch_cut_off_before_any_edit_closed_is_still_an_error(self):
        self.assertErrorCode(
            lambda: parseChapterEditBatch('{"chapterRevision": 7, "edits": [{"operation": "repl'),
            CHAPTER_EDIT_TRUNCATED,
        )

    def test_an_append_cut_off_mid_array_keeps_the_paragraphs_that_finished(self):
        #the run that lost 140,982 characters was exactly this, one append whose object never closed
        raw = (
            '{"chapterRevision": 7, "edits": [{"operation": "appendToChapter", '
            '"newText": ["First finished paragraph.", "Second finished paragraph.", "Third one was still'
        )
        batch = parseChapterEditBatch(raw)

        self.assertTrue(batch["truncated"])
        self.assertEqual(len(batch["edits"]), 1)
        self.assertEqual(
            batch["edits"][0]["newText"],
            ["First finished paragraph.", "Second finished paragraph."],
        )

        result = applyChapterEdits(self.content, batch, partial=True)
        self.assertTrue(result["content"].endswith("First finished paragraph.\n\nSecond finished paragraph."))

    def test_an_append_cut_off_mid_string_is_trimmed_to_the_last_finished_sentence(self):
        raw = (
            '{"chapterRevision": 7, "edits": [{"operation": "appendToChapter", '
            '"newText": "She closed the door. The hall was dark. She reached for the la'
        )
        batch = parseChapterEditBatch(raw)

        self.assertEqual(
            batch["edits"][0]["newText"],
            ["She closed the door. The hall was dark."],
        )

    def test_a_cut_off_insert_keeps_its_anchor_because_the_anchor_is_written_first(self):
        block = self.blocks[1]
        raw = (
            '{"chapterRevision": 7, "edits": [{"operation": "insertAfterBlock", '
            f'"blockId": "{block["blockId"]}", "anchorText": "{block["anchorText"]}", '
            '"newText": ["A whole new paragraph.", "And half of anot'
        )
        batch = parseChapterEditBatch(raw)
        result = applyChapterEdits(self.content, batch, partial=True)

        self.assertEqual(
            result["content"],
            "one alpha\n\ntwo bravo\n\nA whole new paragraph.\n\nthree charlie\n\nfour delta",
        )

    def test_a_cut_off_replacement_is_never_salvaged(self):
        #half a replacement would delete the original block and leave a fragment where it was, so losing the run is the safer failure
        block = self.blocks[0]
        raw = (
            '{"chapterRevision": 7, "edits": [{"operation": "replaceBlock", '
            f'"blockId": "{block["blockId"]}", "anchorText": "{block["anchorText"]}", '
            '"newText": ["A finished paragraph.", "And half of anot'
        )
        self.assertErrorCode(lambda: parseChapterEditBatch(raw), CHAPTER_EDIT_TRUNCATED)

    def test_a_cut_off_append_with_no_finished_sentence_yet_is_still_an_error(self):
        raw = (
            '{"chapterRevision": 7, "edits": [{"operation": "appendToChapter", '
            '"newText": "She closed the door behind her and'
        )
        self.assertErrorCode(lambda: parseChapterEditBatch(raw), CHAPTER_EDIT_TRUNCATED)

    def test_finished_edits_and_a_cut_off_append_are_both_kept(self):
        raw = (
            '{"chapterRevision": 7, "edits": ['
            + json.dumps(self.edit(0, "one EDITED"))
            + ', {"operation": "appendToChapter", "newText": ["A finished paragraph.", "still writ'
        )
        batch = parseChapterEditBatch(raw)
        result = applyChapterEdits(self.content, batch, partial=True)

        self.assertEqual(len(batch["edits"]), 2)
        self.assertEqual(
            result["content"],
            "one EDITED\n\ntwo bravo\n\nthree charlie\n\nfour delta\n\nA finished paragraph.",
        )

    def test_a_cut_off_append_that_degenerated_into_junk_keeps_only_the_real_prose(self):
        #a real cancelled run collapsed into thousands of repeated backticks after two sentences
        junk = " ".join("`" * 1 for _ in range(400))
        raw = (
            '{"chapterRevision": 7, "edits": [{"operation": "appendToChapter", '
            f'"newText": "She closed the door. The hall was dark. {junk}'
        )
        batch = parseChapterEditBatch(raw)

        self.assertEqual(
            batch["edits"][0]["newText"],
            ["She closed the door. The hall was dark."],
        )

    def test_the_block_id_decides_the_target_and_a_quote_is_ignored(self):
        misfiled = {**self.edit(2, "three EDITED"), "blockId": "p_001"}
        result = applyChapterEdits(self.content, self.batch(misfiled), partial=True)

        self.assertEqual(result["rejected"], [])
        self.assertEqual(
            result["content"],
            "three EDITED\n\ntwo bravo\n\nthree charlie\n\nfour delta",
        )

    def test_a_replace_with_an_end_block_rewrites_the_whole_range(self):
        flatRange = {
            "operation": "replaceBlock",
            "blockId": "p_002",
            "endBlockId": "p_003",
            "newText": ["middle rewritten"],
        }
        result = applyChapterEdits(self.content, {"edits": [flatRange]})

        self.assertEqual(result["content"], "one alpha\n\nmiddle rewritten\n\nfour delta")
        self.assertEqual(result["edits"][0]["operation"], "replaceBlockRange")
        self.assertEqual(result["edits"][0]["deletedBlockIds"], ["p_002", "p_003"])

    def test_an_end_block_that_repeats_the_block_is_a_single_edit(self):
        cases = [
            ("replaceBlock", "one alpha\n\nNEW\n\nthree charlie\n\nfour delta"),
            ("insertAfterBlock", "one alpha\n\ntwo bravo\n\nNEW\n\nthree charlie\n\nfour delta"),
            ("insertBeforeBlock", "one alpha\n\nNEW\n\ntwo bravo\n\nthree charlie\n\nfour delta"),
        ]
        for operationType, expected in cases:
            edit = {
                "operation": operationType,
                "blockId": "p_002",
                "endBlockId": "p_002",
                "newText": ["NEW"],
            }
            result = applyChapterEdits(self.content, {"edits": [edit]})
            self.assertEqual(result["content"], expected, operationType)

    def test_an_append_ignores_whatever_block_ids_came_with_it(self):
        append = {
            "operation": "appendToChapter",
            "blockId": "p_004",
            "endBlockId": "p_004",
            "newText": ["tail"],
        }
        result = applyChapterEdits(self.content, {"edits": [append]})
        self.assertTrue(result["content"].endswith("four delta\n\ntail"))

    def test_loosely_written_block_ids_still_find_their_paragraph(self):
        for looseId in ["3", 3, "p_3", "P_003", " p_003 ", "p3"]:
            edit = {"operation": "replaceBlock", "blockId": looseId, "newText": ["three EDITED"]}
            result = applyChapterEdits(self.content, {"edits": [edit]})
            self.assertEqual(
                result["content"],
                "one alpha\n\ntwo bravo\n\nthree EDITED\n\nfour delta",
                looseId,
            )

    def test_an_anchor_that_could_be_two_blocks_is_not_guessed_at(self):
        content = "the same line here\n\nsomething else entirely\n\nthe same line here"
        blocks = chapterBlocks(content)
        ambiguous = {
            "operation": "replaceBlock",
            "blockId": "p_009",
            "anchorText": blocks[0]["anchorText"],
            "newText": "guessed",
        }
        self.assertErrorCode(
            lambda: applyChapterEdits(
                content, self.batch(ambiguous), partial=True
            ),
            CHAPTER_EDIT_TARGET_MISMATCH,
        )

    def test_the_schema_is_one_flat_shape_for_every_edit(self):
        schema = chapterEditOperationSchema()
        self.assertNotIn("oneOf", schema)
        self.assertNotIn("anyOf", schema)
        self.assertEqual(
            set(schema["properties"]),
            {"operation", "blockId", "endBlockId", "newText"},
        )
        self.assertEqual(set(schema["required"]), set(schema["properties"]))
        self.assertEqual(
            schema["properties"]["operation"]["enum"],
            ["replaceBlock", "insertBeforeBlock", "insertAfterBlock", "appendToChapter"],
        )
        self.assertEqual(set(chapterEditBatchSchema()["properties"]), {"edits"})


class SingleNewlineBlockGranularityTest(unittest.TestCase):
    #prose pasted or imported without blank lines between paragraphs used to collapse into one giant block
    def test_single_newline_paragraphs_do_not_collapse_into_one_block(self):
        content = (
            "first paragraph line\n"
            "second paragraph line\n"
            "third paragraph line"
        )
        blocks = chapterBlocks(content)
        self.assertEqual(
            [block["text"] for block in blocks],
            ["first paragraph line", "second paragraph line", "third paragraph line"],
        )

    def test_editing_one_single_newline_block_leaves_its_neighbours_untouched(self):
        content = (
            "first paragraph line\n"
            "second paragraph line\n"
            "third paragraph line"
        )
        blocks = chapterBlocks(content)
        edit = {
            "operation": "replaceBlock",
            "chapterRevision": 3,
            "blockId": blocks[1]["blockId"],
            "anchorText": blocks[1]["anchorText"],
            "newText": "second paragraph line EDITED",
        }
        result = applyChapterEdits(
            content, {"chapterRevision": 3, "edits": [edit]}
        )
        self.assertEqual(
            result["content"],
            "first paragraph line\nsecond paragraph line EDITED\nthird paragraph line",
        )

    def test_scene_break_is_detected_across_single_newlines(self):
        content = "before text here\n***\nafter text here"
        blocks = chapterBlocks(content)
        self.assertEqual(
            [block["type"] for block in blocks],
            ["paragraph", "sceneBreak", "paragraph"],
        )


class ChapterOperationTest(unittest.TestCase):
    def setUp(self):
        self.content = "first paragraph\n\n***\n\nlast paragraph"
        self.blocks = chapterBlocks(self.content)
        self.firstBlock = self.blocks[0]
        self.sceneBlock = self.blocks[1]
        self.lastBlock = self.blocks[2]

    def assertErrorCode(self, callback, code):
        with self.assertRaises(ChapterEditError) as context:
            callback()
        self.assertEqual(context.exception.code, code)

    def validatedEdit(self, operation):
        batch = parseChapterEditBatch(json.dumps(operation))
        self.assertEqual(len(batch["edits"]), 1)
        return validateChapterOperation(batch["edits"][0])

    def operation(self, operationType, **fields):
        return {
            "operation": operationType,
            "chapterRevision": 7,
            **fields,
        }

    def test_block_ids_and_prompt_map_are_deterministic_and_compact(self):
        self.assertEqual(
            [block["blockId"] for block in self.blocks],
            ["p_001", "s_001", "p_002"],
        )
        self.assertEqual(self.firstBlock["anchorText"], "first paragraph")
        promptBlock = blockMapForPrompt(self.blocks)[0]
        self.assertEqual(
            set(promptBlock),
            {"blockId", "type", "index", "startsWith"},
        )
        self.assertEqual(promptBlock["startsWith"], self.firstBlock["anchorText"])

    def test_a_long_block_gets_a_word_trimmed_anchor(self):
        #the advertised anchor has to be copyable, so it never ends halfway through a word
        content = " ".join(["sentence"] * 40)
        block = chapterBlocks(content)[0]
        self.assertLess(len(block["anchorText"]), len(content))
        self.assertTrue(content.startswith(block["anchorText"]))
        self.assertFalse(block["anchorText"].endswith("sent"))

        operation = self.operation(
            "replaceBlock",
            blockId=block["blockId"],
            anchorText=block["anchorText"],
            newText="rewritten",
        )
        self.assertEqual(
            applyChapterEdits(content, {"edits": [operation]})["content"],
            "rewritten",
        )

    def test_anchor_field_nickname_is_accepted_instead_of_being_discarded(self):
        #exactly what qwen sent: right block, right revision, good prose, one shortened field name
        operation = {
            "operation": "replaceBlock",
            "chapterRevision": 7,
            "blockId": self.firstBlock["blockId"],
            "anchor": self.firstBlock["anchorText"],
            "newText": "rewritten paragraph",
        }
        result = applyChapterEdits(self.content, {"edits": [operation]})
        self.assertEqual(result["content"], "rewritten paragraph\n\n***\n\nlast paragraph")

    def test_range_anchor_nicknames_are_accepted(self):
        content = "before\n\nreplace one\n\nreplace two"
        blocks = chapterBlocks(content)
        operation = {
            "operation": "replaceBlockRange",
            "chapterRevision": 7,
            "startBlockId": blocks[1]["blockId"],
            "startAnchor": blocks[1]["anchorText"],
            "endBlockId": blocks[2]["blockId"],
            "endAnchor": blocks[2]["anchorText"],
            "newText": "merged",
        }
        result = applyChapterEdits(content, {"edits": [operation]})
        self.assertEqual(result["content"], "before\n\nmerged")

    def test_a_quote_that_matches_nothing_no_longer_blocks_the_edit(self):
        operation = {
            "operation": "replaceBlock",
            "chapterRevision": 7,
            "blockId": self.firstBlock["blockId"],
            "anchor": "something else entirely, from a different chapter",
            "newText": "rewritten paragraph",
        }
        result = applyChapterEdits(self.content, {"edits": [operation]})
        self.assertTrue(result["content"].startswith("rewritten paragraph\n\n***"))

    def test_the_real_field_name_wins_when_both_are_sent(self):
        operation = {
            "operation": "replaceBlock",
            "chapterRevision": 7,
            "blockId": self.firstBlock["blockId"],
            "anchorText": self.firstBlock["anchorText"],
            "anchor": "stale nonsense from an older draft entirely",
            "newText": "rewritten paragraph",
        }
        result = applyChapterEdits(self.content, {"edits": [operation]})
        self.assertEqual(result["content"], "rewritten paragraph\n\n***\n\nlast paragraph")

    def test_a_leftover_hash_field_is_ignored_rather_than_fatal(self):
        #the hashes are gone but a model that learned the old shape should not lose a generation over it
        operation = {
            "operation": "replaceBlock",
            "chapterRevision": 7,
            "blockId": self.firstBlock["blockId"],
            "anchorText": self.firstBlock["anchorText"],
            "expectedTextHash": "0" * 64,
            "newText": "rewritten paragraph",
        }
        result = applyChapterEdits(self.content, {"edits": [operation]})
        self.assertEqual(result["content"], "rewritten paragraph\n\n***\n\nlast paragraph")

    def test_a_retyped_anchor_still_matches(self):
        #models reflow whitespace and straighten quotes when they retype instead of copying, none of that is a real mismatch
        content = "she said “not tonight” and turned away—slowly\n\nlast paragraph"
        blocks = chapterBlocks(content)
        operation = self.operation(
            "replaceBlock",
            blockId=blocks[0]["blockId"],
            anchorText='she said  "not tonight"  and turned away-slowly',
            newText="rewritten",
        )
        result = applyChapterEdits(content, {"edits": [operation]})
        self.assertEqual(result["content"], "rewritten\n\nlast paragraph")

    def test_a_short_anchor_on_the_block_it_names_is_good_enough(self):
        #the revision lock already proves the block id names a real current paragraph, so the quote only has to agree with it
        content = "the long opening paragraph that goes on for a while\n\nlast paragraph"
        blocks = chapterBlocks(content)
        operation = self.operation(
            "replaceBlock",
            blockId=blocks[0]["blockId"],
            anchorText="the long",
            newText="rewritten",
        )
        result = applyChapterEdits(content, {"edits": [operation]})
        self.assertEqual(result["content"], "rewritten\n\nlast paragraph")

    def test_a_reworded_anchor_still_finds_the_block_its_id_names(self):
        #a real run died on this: the model got the block id right and retyped the sentence from memory with three words added
        content = (
            "Outside the sterile chambers, a world unfolded, an expanse of rolling hills "
            "drenched in violet twilight.\n\nAlex stepped through the doorway, the key "
            "clinking against his pocket."
        )
        blocks = chapterBlocks(content)
        operation = self.operation(
            "replaceBlock",
            blockId=blocks[0]["blockId"],
            anchorText="Outside the confines of the sterile chambers, a world unfolded",
            newText="rewritten",
        )
        result = applyChapterEdits(content, {"edits": [operation]})
        self.assertTrue(result["content"].startswith("rewritten"))
        self.assertIn("Alex stepped through the doorway", result["content"])

    def test_a_quote_from_another_paragraph_does_not_move_the_edit(self):
        content = (
            "Outside the sterile chambers, a world unfolded, an expanse of rolling hills "
            "drenched in violet twilight.\n\nAlex stepped through the doorway, the key "
            "clinking against his pocket."
        )
        blocks = chapterBlocks(content)
        operation = self.operation(
            "replaceBlock",
            blockId=blocks[1]["blockId"],
            anchorText="a world unfolded, an expanse of rolling hills drenched in violet",
            newText="rewritten",
        )
        result = applyChapterEdits(content, {"edits": [operation]})
        self.assertTrue(result["content"].startswith("Outside the sterile chambers"))
        self.assertTrue(result["content"].endswith("rewritten"))
        self.assertNotIn("Alex stepped through the doorway", result["content"])

    def test_replace_block(self):
        operation = self.operation(
            "replaceBlock",
            blockId=self.firstBlock["blockId"],
            anchorText=self.firstBlock["anchorText"],
            newText="rewritten paragraph",
        )
        result = applyChapterEdits(self.content, {"edits": [operation]})
        self.assertEqual(result["content"], "rewritten paragraph\n\n***\n\nlast paragraph")
        self.assertEqual(result["edits"][0]["deletedBlockIds"], ["p_001"])
        self.assertEqual(result["edits"][0]["insertedBlockIds"], ["p_001"])

    def test_replace_block_range_deletes_all_inclusive_blocks(self):
        content = "before\n\nreplace one\n\n***\n\nreplace two\n\nafter"
        blocks = chapterBlocks(content)
        operation = self.operation(
            "replaceBlockRange",
            startBlockId=blocks[1]["blockId"],
            startAnchorText=blocks[1]["anchorText"],
            endBlockId=blocks[3]["blockId"],
            endAnchorText=blocks[3]["anchorText"],
            newText="rewritten middle",
        )

        result = applyChapterEdits(content, {"edits": [operation]})

        self.assertEqual(result["content"], "before\n\nrewritten middle\n\nafter")
        self.assertEqual(result["edits"][0]["deletedBlockIds"], ["p_002", "s_001", "p_003"])

    def test_replace_block_range_can_replace_through_final_block(self):
        content = "keep this\n\nold ending one\n\nold ending two"
        blocks = chapterBlocks(content)
        operation = self.operation(
            "replaceBlockRange",
            startBlockId=blocks[1]["blockId"],
            startAnchorText=blocks[1]["anchorText"],
            endBlockId=blocks[-1]["blockId"],
            endAnchorText=blocks[-1]["anchorText"],
            newText="new ending",
        )

        result = applyChapterEdits(content, {"edits": [operation]})

        self.assertEqual(result["content"], "keep this\n\nnew ending")

    def test_replace_block_range_rejects_invalid_targets_and_order(self):
        blocks = self.blocks
        reversedRange = self.operation(
            "replaceBlockRange",
            startBlockId=blocks[2]["blockId"],
            startAnchorText=blocks[2]["anchorText"],
            endBlockId=blocks[0]["blockId"],
            endAnchorText=blocks[0]["anchorText"],
            newText="replacement",
        )
        changedAnchor = {**reversedRange, "startAnchorText": "text that is nowhere in this chapter"}
        unknownBlock = {**reversedRange, "startBlockId": "p_999"}

        self.assertErrorCode(
            lambda: applyChapterEdits(self.content, {"edits": [reversedRange]}),
            CHAPTER_EDIT_TARGET_MISMATCH,
        )
        self.assertErrorCode(
            lambda: applyChapterEdits(self.content, {"edits": [changedAnchor]}),
            CHAPTER_EDIT_TARGET_MISMATCH,
        )
        self.assertErrorCode(
            lambda: applyChapterEdits(self.content, {"edits": [unknownBlock]}),
            CHAPTER_EDIT_TARGET_MISMATCH,
        )

    def test_replace_block_range_drops_a_stray_field_instead_of_dying_on_it(self):
        operation = self.operation(
            "replaceBlockRange",
            startBlockId="p_001",
            startAnchorText="first paragraph",
            endBlockId="p_002",
            endAnchorText="last paragraph",
            newText="replacement",
            extra=True,
        )

        self.assertNotIn("extra", self.validatedEdit(operation))

    def test_replace_block_range_still_needs_every_required_field(self):
        operation = self.operation(
            "replaceBlockRange",
            startBlockId="p_001",
            startAnchorText="first paragraph",
            newText="replacement",
        )

        self.assertErrorCode(
            lambda: self.validatedEdit(operation),
            CHAPTER_EDIT_INVALID_OPERATION,
        )

    def test_scene_break_can_be_replaced(self):
        operation = self.operation(
            "replaceBlock",
            blockId=self.sceneBlock["blockId"],
            anchorText=self.sceneBlock["anchorText"],
            newText="a quiet turn",
        )
        result = applyChapterEdits(self.content, {"edits": [operation]})
        self.assertIn("first paragraph\n\na quiet turn\n\nlast paragraph", result["content"])

    def test_insert_operations_use_target_anchor(self):
        before = self.operation(
            "insertBeforeBlock",
            blockId=self.lastBlock["blockId"],
            anchorText=self.lastBlock["anchorText"],
            newText="new setup\n\nsecond setup",
        )
        after = self.operation(
            "insertAfterBlock",
            blockId=self.firstBlock["blockId"],
            anchorText=self.firstBlock["anchorText"],
            newText="new follow-up",
        )
        self.assertIn("second setup\n\nlast paragraph", applyChapterEdits(self.content, {"edits": [before]})["content"])
        self.assertIn("first paragraph\n\nnew follow-up\n\n***", applyChapterEdits(self.content, {"edits": [after]})["content"])

    def test_append_lands_at_the_end(self):
        operation = self.operation("appendToChapter", newText="final paragraph")
        result = applyChapterEdits(self.content, {"edits": [operation]})
        self.assertTrue(result["content"].endswith("last paragraph\n\nfinal paragraph"))

    def test_parser_digs_the_json_out_of_whatever_the_model_wrapped_it_in(self):
        raw = (
            '{"operation":"appendToChapter","chapterRevision":7,'
            '"newText":"continue"}'
        )
        expected = {
            "operation": "appendToChapter",
            "newText": "continue",
        }
        for output in (raw, "```json\n" + raw + "\n```", "here is the edit: " + raw, raw + "\n\nlet me know what you think"):
            with self.subTest(output=output):
                batch = parseChapterEditBatch(output)
                self.assertEqual([validateChapterOperation(edit) for edit in batch["edits"]], [expected])

    def test_parser_still_rejects_output_with_no_object_in_it(self):
        self.assertErrorCode(lambda: parseChapterEditBatch("[]"), CHAPTER_EDIT_INVALID_OPERATION)
        self.assertErrorCode(lambda: parseChapterEditBatch("no json here at all"), CHAPTER_EDIT_INVALID_JSON)
        self.assertErrorCode(lambda: parseChapterEditBatch("   "), CHAPTER_EDIT_INVALID_JSON)

    def test_parser_rejects_legacy_shapes_and_invalid_fields(self):
        cases = [
            {"type": "appendToChapter", "chapterRevision": 7, "newText": "x"},
            {"operation": "replaceBlocks", "chapterRevision": 7, "newText": "x"},
            {"operation": "appendToChapter", "chapterRevision": 7, "newText": ""},
        ]
        for operation in cases:
            self.assertErrorCode(
                lambda operation=operation: self.validatedEdit(operation),
                CHAPTER_EDIT_INVALID_OPERATION,
            )

    def test_a_stray_field_no_longer_bins_the_whole_edit(self):
        #the schema advertised blockId on appendToChapter while the validator called it unsupported, so a legal response could still be thrown away
        operation = {
            "operation": "appendToChapter",
            "chapterRevision": 7,
            "newText": "x",
            "blockId": "p_001",
            "extra": True,
        }
        validated = self.validatedEdit(operation)
        self.assertEqual(set(validated), {"operation", "newText"})

    def test_target_validation_rejects_missing_and_unknown_targets(self):
        missingBlock = self.operation(
            "replaceBlock",
            blockId="",
            newText="replacement",
        )
        unknownBlock = self.operation(
            "replaceBlock",
            blockId="p_999",
            newText="replacement",
        )
        unknownRangeEnd = self.operation(
            "replaceBlock",
            blockId=self.firstBlock["blockId"],
            endBlockId="p_999",
            newText="replacement",
        )
        self.assertErrorCode(
            lambda: self.validatedEdit(missingBlock),
            CHAPTER_EDIT_INVALID_OPERATION,
        )
        self.assertErrorCode(
            lambda: applyChapterEdits(self.content, {"edits": [unknownBlock]}),
            CHAPTER_EDIT_TARGET_MISMATCH,
        )
        self.assertErrorCode(
            lambda: applyChapterEdits(self.content, {"edits": [unknownRangeEnd]}),
            CHAPTER_EDIT_TARGET_MISMATCH,
        )


if __name__ == "__main__":
    unittest.main()
