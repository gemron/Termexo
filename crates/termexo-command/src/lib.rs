//! Adapt a shared command to the standalone server. Registration and authorization
//! stay in the remote allowlist. Merely annotating a function never exposes it.
use heck::ToLowerCamelCase;
use proc_macro::TokenStream;
use quote::quote;
use syn::{parse_macro_input, FnArg, ItemFn, Pat, ReturnType, Type};

fn type_name(ty: &Type) -> Option<String> {
    let Type::Path(path) = ty else { return None };
    Some(path.path.segments.last()?.ident.to_string())
}

#[proc_macro_attribute]
pub fn command(_attr: TokenStream, item: TokenStream) -> TokenStream {
    let function = parse_macro_input!(item as ItemFn);
    let sig = &function.sig;
    let name = &sig.ident;
    let mut inputs = Vec::new();
    for input in &sig.inputs {
        let FnArg::Typed(arg) = input else {
            return syn::Error::new_spanned(input, "expected a free function")
                .into_compile_error()
                .into();
        };
        let Pat::Ident(param) = &*arg.pat else {
            return syn::Error::new_spanned(input, "expected a named argument")
                .into_compile_error()
                .into();
        };
        let key = param.ident.to_string().to_lower_camel_case();
        inputs.push(match type_name(&arg.ty).as_deref() {
            Some("State") => quote!(app.state()),
            Some("AppHandle") => quote!(app.clone()),
            Some("Option") => quote!(crate::runtime::argument(&args, #key, true)?),
            _ => quote!(crate::runtime::argument(&args, #key, false)?),
        });
    }
    let mut call = quote!(super::#name(#(#inputs),*));
    if sig.asyncness.is_some() {
        call = quote!(#call.await);
    }
    if matches!(&sig.output, ReturnType::Type(_, ty) if type_name(ty).as_deref() == Some("Result"))
    {
        call = quote!(#call.map_err(serde_json::Value::String)?);
    }
    let mut body =
        quote!(serde_json::to_value(#call).map_err(|e| serde_json::Value::String(e.to_string())));
    if sig.asyncness.is_none() {
        body = quote! {
            tokio::task::spawn_blocking(move || #body).await
                .map_err(|e| serde_json::Value::String(e.to_string()))?
        };
    }
    quote! {
        #function
        pub(crate) mod #name {
            #[allow(unused_variables)]
            pub(crate) async fn invoke(
                app: crate::runtime::AppHandle, args: serde_json::Value,
            ) -> Result<serde_json::Value, serde_json::Value> {
                #body
            }
        }
    }
    .into()
}
