/**
 * Jupyter Notebook (.ipynb) type definitions.
 *
 * Used by `src/utils/notebook.ts` (reading/rendering the raw .ipynb format)
 * and `src/tools/NotebookEditTool/NotebookEditTool.ts` (read-before-edit
 * validation of the parsed notebook JSON).
 */

/** Raw .ipynb notebook JSON structure. */
export type NotebookContent = {
    cells: NotebookCell[];
    metadata: {
        language_info?: {
            name?: string;
        };
        [key: string]: unknown;
    };
    nbformat?: number;
    nbformat_minor?: number;
};

export type NotebookCellType = 'code' | 'markdown' | 'raw'

/** A single cell in a Jupyter notebook. */
export type NotebookCell = {
    id?: string;
    cell_type: NotebookCellType;
    source: string | string[];
    execution_count?: number | null;
    outputs?: NotebookOutput[];
    metadata?: Record<string, unknown>;
    attachments?: Record<string, unknown>;
};

export type NotebookOutput =
    | NotebookStreamOutput
    | NotebookExecuteResultOutput
    | NotebookDisplayDataOutput
    | NotebookErrorOutput;

export type NotebookStreamOutput = {
    output_type: 'stream';
    name?: string;
    text: string | string[];
};

export type NotebookExecuteResultOutput = {
    output_type: 'execute_result';
    execution_count?: number | null;
    data?: Record<string, unknown>;
    metadata?: Record<string, unknown>;
};

export type NotebookDisplayDataOutput = {
    output_type: 'display_data';
    data?: Record<string, unknown>;
    metadata?: Record<string, unknown>;
};

export type NotebookErrorOutput = {
    output_type: 'error';
    ename?: string;
    evalue?: string;
    traceback?: string[];
};

/** Raw output of a single cell (alias for readability in utils/notebook.ts). */
export type NotebookCellOutput = NotebookOutput;

/** Extracted image from notebook cell output (used by cellOutputToToolResult). */
export type NotebookOutputImage = {
    image_data: string;
    media_type: 'image/png' | 'image/jpeg';
};

/** Processed cell representation used for tool results (from utils/notebook.ts). */
export type NotebookCellSource = {
    cellType: 'code' | 'markdown' | 'raw';
    source: string;
    cell_id: string;
    execution_count?: number;
    language?: string;
    outputs?: NotebookCellSourceOutput[];
};

export type NotebookCellSourceOutput = {
    output_type: 'stream' | 'execute_result' | 'display_data' | 'error';
    text?: string;
    image?: {
        image_data: string;
        media_type: string;
    };
};
