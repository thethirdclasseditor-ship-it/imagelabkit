export interface ToolGuideContent {
  heading: string;
  overview: string[];
  steps: string[];
  specs: string[];
  useCases: { title: string; text: string }[];
  troubleshooting: { problem: string; fix: string }[];
}

/**
 * Tool-specific help content shown by <ToolGuide slug="..." /> on each tool page.
 * The key is the page slug (for example "compress-pdf").
 */
export const TOOL_GUIDES: Record<string, ToolGuideContent> = {
  'compress-pdf': {
    heading: 'How the PDF compressor works',
    overview: [
      'Large PDFs are a common blocker: email services, job portals, government forms and school systems often reject attachments above a few megabytes. This tool reduces a PDF’s size directly in your browser, so you can meet those limits without sending the document to a server.',
      'It offers three modes because PDFs differ. Scanned and photo-heavy files shrink the most when each page is re-encoded as an optimized image. Text-based PDFs are already small, so they are better served by a structure-only mode that keeps the text selectable.',
    ],
    steps: [
      'Add one or more PDF files by dragging them in or choosing them from your device.',
      'Pick a level: Recommended (Balanced), Maximum Compression, or Keep Selectable Text.',
      'Start the compression and wait for the progress message to finish. Bigger files take longer because all work happens on your device.',
      'Check the new file size, then download the result. When you compress several PDFs at once, you can download them together as one ZIP.',
    ],
    specs: [
      'Input: PDF files only (.pdf). Each file is checked for a genuine PDF header, so empty or renamed non-PDF files are rejected.',
      'Recommended (Balanced) re-renders pages at about 144 DPI, and Maximum Compression at about 108 DPI, then stores them as compressed JPEG images.',
      'Keep Selectable Text leaves the pages as they are, clears the title, producer and creator metadata, and repacks the file structure. Savings are usually smaller.',
      'In Balanced and Maximum modes the text becomes part of the page image, so it can no longer be selected, searched or copied.',
      'There is no upload limit because nothing is uploaded. Very large files are limited only by your device’s memory.',
    ],
    useCases: [
      { title: 'Applications and portals', text: 'Bring a scanned certificate, CV or ID copy under the attachment limit of a job or admission form.' },
      { title: 'Email attachments', text: 'Shrink a multi-page scan so it is not bounced for size.' },
      { title: 'Cloud storage and chat', text: 'Reduce phone-scanned documents before you store or share them.' },
      { title: 'Contracts and invoices', text: 'Use Keep Selectable Text so search and copy still work after the file gets smaller.' },
    ],
    troubleshooting: [
      { problem: 'The file barely got smaller', fix: 'Text-only PDFs are already compact. Try Keep Selectable Text, or compress the original scan instead of a copy that was already compressed.' },
      { problem: 'Text looks soft after compressing', fix: 'Maximum Compression trades sharpness for size. Run the original file again with Recommended (Balanced), or use Keep Selectable Text if the PDF contains real text.' },
      { problem: 'It says the PDF is password-protected', fix: 'Remove the password first with the Unlock PDF tool (you need to know the password), then compress the unlocked copy.' },
      { problem: 'The result is larger than the original', fix: 'This can happen with small text PDFs that were already optimized. Use Keep Selectable Text, or simply keep the original file.' },
    ],
  },

  'merge-pdf': {
    heading: 'How to merge PDF files',
    overview: [
      'Combining PDFs is a routine step when you assemble an application packet, attach annexes to a contract, or turn several scanned sheets into one file. This tool joins the PDFs you add into a single document, in the order you choose, without uploading anything.',
      'Pages are copied from each source file as they are, so text, images and layout in the merged PDF match the originals.',
    ],
    steps: [
      'Add two or more PDF files by dragging them in or choosing them from your device.',
      'Use the up and down arrows beside each file to set the order, and remove any file you added by mistake.',
      'Type a name for the merged file, or keep the default name.',
      'Run the merge and download the combined PDF.',
    ],
    specs: [
      'At least two valid PDF files are required.',
      'Input: PDF files only (.pdf). Each file is checked for a genuine PDF header.',
      'Password-protected PDFs cannot be merged until they are unlocked.',
      'The output is one standard PDF whose page count is the total of all the files you added.',
      'There is no fixed file-count or size limit. Very large batches depend on your device’s memory.',
    ],
    useCases: [
      { title: 'Application packets', text: 'Join an ID copy, certificates and a cover letter into one upload.' },
      { title: 'Contracts and annexes', text: 'Attach schedules and signed pages in the right order before sending.' },
      { title: 'Scanned pages', text: 'Combine separately scanned sheets into one continuous document.' },
      { title: 'Receipts and invoices', text: 'Bundle a month of receipts into a single file for an expense claim.' },
    ],
    troubleshooting: [
      { problem: 'It asks for at least 2 PDF files', fix: 'Merging needs two or more valid files. Check that none of the files you added was rejected as non-PDF or unreadable.' },
      { problem: 'A file is rejected as password-protected', fix: 'Unlock it first with the Unlock PDF tool, then add the unlocked copy.' },
      { problem: 'The pages are in the wrong order', fix: 'Reorder the files with the arrows before you merge. If you need to change the order of pages inside one file, split it first and merge the parts in the order you want.' },
      { problem: 'The merged file is too large to send', fix: 'Run the merged PDF through the Compress PDF tool afterwards.' },
    ],
  },

  'split-pdf': {
    heading: 'How to split and extract PDF pages',
    overview: [
      'Splitting lets you keep only the pages you need: one chapter from a long report, the signature page of a contract, or a single sheet from a scanned batch. You choose pages with a simple range, and the new file is created on your device, so a private document never has to be shared with an online service.',
      'You can export the selection as one new PDF, or turn each selected page into its own PDF and download them together as a ZIP.',
    ],
    steps: [
      'Add the PDF you want to split. The tool reads its page count.',
      'Enter the pages to extract, such as 1-3, 5, 8-10, or use a preset for the first page, odd pages or even pages. Leave the field blank to use every page.',
      'Choose Single PDF to combine the selected pages into one file, or Separate (ZIP) to get one PDF per page.',
      'Run the extraction and download the result.',
    ],
    specs: [
      'Page ranges use numbers separated by commas, with a hyphen for a range, for example 2, 4-6, 9.',
      'Pages are output in the order you type them. Repeated pages are ignored, and a reversed range such as 5-3 outputs those pages in reverse order.',
      'Presets: first page, odd pages and even pages. Clearing the field selects all pages.',
      'Separate mode downloads a ZIP named after your file, containing one PDF for each selected page.',
      'Every page number must exist in the document. A number above the page count is reported as an error.',
      'Password-protected PDFs must be unlocked first.',
    ],
    useCases: [
      { title: 'Extract a chapter', text: 'Pull a section out of a long report or textbook PDF.' },
      { title: 'Share one page', text: 'Send only the page a recipient needs instead of the whole file.' },
      { title: 'Separate a scanned batch', text: 'Split a stack that was scanned as one PDF into individual pages.' },
      { title: 'Drop unwanted pages', text: 'Extract everything except the pages you do not want, for example 1-4, 7-12.' },
    ],
    troubleshooting: [
      { problem: 'It says a page is out of bounds', fix: 'Your range includes a number higher than the page count of the file. Check the total pages shown and adjust the range.' },
      { problem: 'The range is rejected', fix: 'Use only digits, commas and hyphens, for example 1-3, 6. Letters and other symbols are not accepted.' },
      { problem: 'The pages come out in an unexpected order', fix: 'Pages follow the order you type them. Type 3, 1, 2 to get that order, or list them from low to high for the original order.' },
      { problem: 'It says the PDF is password-protected', fix: 'Use the Unlock PDF tool first (you need to know the password), then split the unlocked copy.' },
    ],
  },

  'pdf-to-jpg': {
    heading: 'How to convert PDF pages to images',
    overview: [
      'Turning PDF pages into images is useful when a website only accepts JPG or PNG uploads, when you want to place a page in a slide or design, or when you need a picture of one page to share in a chat. This tool draws each page in your browser and lets you choose the format and sharpness.',
      'Nothing is uploaded: the pages are rendered on your device and the images are created locally.',
    ],
    steps: [
      'Add the PDF you want to convert.',
      'Choose an output format: JPG, PNG or WEBP.',
      'Pick the image quality (Standard, High HD or Ultra HD). Optionally enter a page range such as 1-3, 5 to convert only some pages.',
      'Convert, then download single pages from the preview grid or all pages together as a ZIP.',
    ],
    specs: [
      'Formats: JPG for photos and smaller files, PNG for lossless output that keeps text and graphics sharp, and WEBP for compact files.',
      'Quality presets render pages at 1.5×, 2× and 3× the standard 72 DPI size, which is roughly 108, 144 and 216 DPI.',
      'JPG and WEBP are exported at 90% quality. PNG is lossless.',
      'Pages that would create a very large image are automatically scaled down to stay within a safe browser limit of about 16 megapixels.',
      'Page ranges use commas and hyphens, for example 1-3, 7. Leave the field blank to convert every page.',
      'Password-protected PDFs must be unlocked first.',
    ],
    useCases: [
      { title: 'Upload forms that reject PDFs', text: 'Submit a form page or certificate as a JPG where PDF files are not accepted.' },
      { title: 'Slides and documents', text: 'Place a page from a report into a presentation or a design.' },
      { title: 'Quick previews', text: 'Share one page as an image in a chat without sending the full file.' },
      { title: 'Reference images', text: 'Use PNG pages as references or backgrounds in design work.' },
    ],
    troubleshooting: [
      { problem: 'The images look blurry', fix: 'Switch to High HD or Ultra HD, and use PNG for pages that contain a lot of small text.' },
      { problem: 'A large PDF is slow or the tab runs out of memory', fix: 'Convert a smaller page range at a time, or choose Standard quality.' },
      { problem: 'The image files are very large', fix: 'Ultra HD PNG produces the biggest files. Use JPG or WEBP for photo-heavy pages.' },
      { problem: 'It says the PDF is password-protected', fix: 'Use the Unlock PDF tool first (you need to know the password), then convert the unlocked copy.' },
    ],
  },
};
